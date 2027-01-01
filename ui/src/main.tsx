import "@fontsource-variable/outfit";
import "@fontsource-variable/plus-jakarta-sans";
import "@fontsource-variable/jetbrains-mono";
import { render } from "@solidjs/web";
import { App } from "./App";

const root = document.getElementById("root");
if (!root) {
  throw new Error("Missing #root mount element");
}

render(() => <App />, root);
