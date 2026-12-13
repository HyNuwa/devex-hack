import { KoiosProvider } from "@meshsdk/core";

export function preprodProvider(url: string, origin: string): KoiosProvider {
  const provider = new KoiosProvider(new URL(url, origin).href);
  // Mesh 2.0.1 sets Bearer undefined for custom URLs, even for anonymous requests.
  const { _axiosInstance } = provider as unknown as {
    _axiosInstance: { defaults: { headers: { Authorization?: string } } };
  };
  delete _axiosInstance.defaults.headers.Authorization;
  return provider;
}
