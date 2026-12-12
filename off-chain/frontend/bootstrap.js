import("./app.ts").catch((error) => {
  console.error(error);
  document.getElementById("notice").textContent = "The wallet library could not start. See the browser console.";
});
