import { $ } from "../utils/dom.js";

export const dialog = $("#app-dialog");

export function showDialog(content) {
  dialog.classList.remove("navigation-drawer-dialog", "filter-drawer-dialog", "order-agent-dialog");
  $("#dialog-content").innerHTML = content;
  if (!dialog.open) dialog.showModal();
}

dialog.addEventListener("cancel", (event) => {
  event.preventDefault();
  dialog.close();
});

