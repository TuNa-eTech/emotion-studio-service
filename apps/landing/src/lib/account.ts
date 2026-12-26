import { setupAuth } from "./auth.ts";

export const dialog = document.querySelector<HTMLDialogElement>("#account")!;
const signIn = document.querySelector<HTMLButtonElement>("header [data-account-trigger]")!;
const profileLink = document.querySelector<HTMLAnchorElement>("[data-profile-link]")!;

export function showAccountLink(signedIn: boolean) {
  signIn.hidden = signedIn;
  profileLink.hidden = !signedIn;
}

export const account = setupAuth(dialog.querySelector<HTMLElement>("#web-signin")!, () => {
  dialog.close();
  showAccountLink(true);
  profileLink.focus({ preventScroll: true });
  window.dispatchEvent(new Event("account:signed-in"));
});
