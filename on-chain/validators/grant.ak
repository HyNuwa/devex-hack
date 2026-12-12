use aiken/collection/list
use aiken/crypto.{VerificationKeyHash}
use aiken/interval
use cardano/address.{Address, Inline, VerificationKey}
use cardano/assets.{AssetName, PolicyId, from_lovelace, lovelace_of}
use cardano/transaction.{
  InlineDatum, Input, Output, OutputReference, Transaction, placeholder,
}
use helpers.{
  mock_output_reference, test_policy_id, test_settings_policy,
  test_settings_token_name, with_settings,
}
use protocol_settings

pub type Schedule {
  Pending
  Approved
  Timed { unlock_at: Int }
}

const client = #"22222222222222222222222222222222222222222222222222222222"

const freelancer = #"33333333333333333333333333333333333333333333333333333333"

const stake = #"44444444444444444444444444444444444444444444444444444444"

fn tranche(schedule: Schedule) -> Tranche {
  Tranche { client, freelancer, stake_key: stake, schedule }
}

fn escrow(schedule: Schedule) -> Output {
  Output {
    address: address.from_script(test_policy_id)
      |> address.with_delegation_key(stake),
    value: from_lovelace(10_000_000),
    datum: InlineDatum(tranche(schedule)),
    reference_script: None,
  }
}

fn payout(amount: Int) -> Output {
  Output {
    address: address.from_verification_key(freelancer)
      |> address.with_delegation_key(stake),
    value: from_lovelace(amount),
    datum: transaction.NoDatum,
    reference_script: None,
  }
}

fn scenario(
  schedule: Schedule,
  signer: VerificationKeyHash,
  output: Output,
) -> Transaction {
  Transaction {
    ..placeholder,
    inputs: [
      Input {
        output_reference: mock_output_reference(0),
        output: escrow(schedule),
      },
    ],
    outputs: [output],
    extra_signatories: [signer],
  }
    |> with_settings(False)
}

fn valid(schedule: Schedule, action: Action, tx: Transaction) -> Bool {
  grant.spend(
    test_settings_policy,
    test_settings_token_name,
    Some(tranche(schedule)),
    action,
    mock_output_reference(0),
    tx,
  )
}

test client_approves_and_preserves_escrow() {
  valid(Pending, Approve, scenario(Pending, client, escrow(Approved)))
}

test freelancer_cannot_approve() {
  !valid(Pending, Approve, scenario(Pending, freelancer, escrow(Approved)))
}

test client_cannot_drain_or_change_stake_when_approving() {
  let approved = escrow(Approved)
  let changed = Output {
    ..approved,
    address: address.from_script(test_policy_id),
  }
  let reduced = Output { ..approved, value: from_lovelace(9_000_000) }
  and {
    !valid(Pending, Approve, scenario(Pending, client, changed)),
    !valid(Pending, Approve, scenario(Pending, client, reduced)),
  }
}

test approved_is_withdrawable_only_by_freelancer() {
  let recipient = payout(10_000_000)
  and {
    valid(Approved, Withdraw, scenario(Approved, freelancer, recipient)),
    !valid(Approved, Withdraw, scenario(Approved, client, recipient)),
    !valid(Pending, Withdraw, scenario(Pending, freelancer, recipient)),
  }
}

test payout_must_be_full_and_cannot_be_redirected() {
  let recipient = payout(10_000_000)
  let redirected = Output {
    ..recipient,
    address: address.from_verification_key(client),
  }
  and {
    !valid(
      Approved,
      Withdraw,
      scenario(Approved, freelancer, payout(9_000_000)),
    ),
    !valid(Approved, Withdraw, scenario(Approved, freelancer, redirected)),
  }
}

test timed_tranche_requires_lower_bound_at_unlock() {
  let timed = Timed { unlock_at: 20 }
  let tx = scenario(timed, freelancer, payout(10_000_000))
  and {
    !valid(timed, Withdraw, tx),
    !valid(
      timed,
      Withdraw,
      Transaction { ..tx, validity_range: interval.after(19) },
    ),
    valid(
      timed,
      Withdraw,
      Transaction { ..tx, validity_range: interval.after(20) },
    ),
  }
}

test cannot_reuse_payout_for_multiple_inputs() {
  let tx = scenario(Approved, freelancer, payout(10_000_000))
  let second = Input {
    output_reference: mock_output_reference(1),
    output: escrow(Approved),
  }
  !valid(
    Approved,
    Withdraw,
    Transaction { ..tx, inputs: [second, ..tx.inputs] },
  )
}

test paused_settings_block_release() {
  let tx = scenario(Approved, freelancer, payout(10_000_000))
    |> with_settings(True)
  !valid(Approved, Withdraw, tx)
}

pub type Tranche {
  client: VerificationKeyHash,
  freelancer: VerificationKeyHash,
  stake_key: VerificationKeyHash,
  schedule: Schedule,
}

pub type Action {
  Approve
  Withdraw
}

validator grant(settings_policy: PolicyId, settings_name: AssetName) {
  spend(
    datum: Option<Tranche>,
    action: Action,
    own_ref: OutputReference,
    tx: Transaction,
  ) {
    expect Some(tranche) = datum
    expect Some(own) = list.find(
      tx.inputs,
      fn(input) { input.output_reference == own_ref },
    )
    let locked = own.output
    let stake = Some(Inline(VerificationKey(tranche.stake_key)))
    let amount = lovelace_of(locked.value)
    and {
      !protocol_settings.read(tx, settings_policy, settings_name).pause_protocol,
      locked.address.stake_credential == stake,
      amount > 0,
      locked.value == from_lovelace(amount),
      list.count(
        tx.inputs,
        fn(input) {
          input.output.address.payment_credential == locked.address.payment_credential
        },
      ) == 1,
      when action is {
        Approve -> {
          let approved: Data = Tranche { ..tranche, schedule: Approved }
          and {
            tranche.schedule == Pending,
            list.has(tx.extra_signatories, tranche.client),
            list.any(
              tx.outputs,
              fn(output) {
                output.address == locked.address && output.value == locked.value && output.datum == InlineDatum(
                  approved,
                )
              },
            ),
          }
        }
        Withdraw -> {
          let payout = Address {
            payment_credential: VerificationKey(tranche.freelancer),
            stake_credential: stake,
          }
          and {
            list.has(tx.extra_signatories, tranche.freelancer),
            when tranche.schedule is {
              Pending -> False
              Approved -> True
              Timed { unlock_at } ->
                interval.is_entirely_after(tx.validity_range, unlock_at - 1)
            },
            list.any(
              tx.outputs,
              fn(output) {
                output.address == payout && lovelace_of(output.value) >= amount
              },
            ),
          }
        }
      },
    }
  }

  else(_) {
    fail
  }
}
