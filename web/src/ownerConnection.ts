import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { connectBrowserSession, disconnectBrowserSession, type BoardAccess } from "./api";

const TICKET_FRAGMENT = "#nagare-ticket=";
const BROWSER_PROOF_KEY = "nagare.browser-proof";
const BROWSER_SIGN_IN_LOCK = "nagare.browser-sign-in";
const LOCAL_CREDENTIAL = /^[0-9a-f]{64}$/;

type OwnerConnection = { status: "checking" }
  | { status: "connected"; access: BoardAccess }
  | { status: "disconnected"; error?: string };

async function localOwnerConnection(): Promise<OwnerConnection> {
  let ticket: string | undefined;
  if (window.location.hash.startsWith(TICKET_FRAGMENT)) {
    const url = new URL(window.location.href);
    ticket = url.hash.slice(TICKET_FRAGMENT.length);
    url.hash = "";
    window.history.replaceState(window.history.state, "", url);
    if (!LOCAL_CREDENTIAL.test(ticket)) {
      return { status: "disconnected", error: "This sign-in link is invalid. Run make open again." };
    }
  }

  // Sign-in tabs share both the stored proof and the cookie set by redemption.
  if (ticket !== undefined && navigator.locks) {
    return navigator.locks.request(BROWSER_SIGN_IN_LOCK, () => connectLocalBrowser(ticket));
  }
  return connectLocalBrowser(ticket);
}

async function connectLocalBrowser(ticket?: string): Promise<OwnerConnection> {
  let browserProof: string | null;
  try {
    browserProof = window.localStorage.getItem(BROWSER_PROOF_KEY);
    if (browserProof === null || !LOCAL_CREDENTIAL.test(browserProof)) {
      if (ticket === undefined) return { status: "disconnected" };
      browserProof = Array.from(crypto.getRandomValues(new Uint8Array(32)), (byte) => byte.toString(16).padStart(2, "0")).join("");
      window.localStorage.setItem(BROWSER_PROOF_KEY, browserProof);
    }
  } catch {
    return ticket === undefined ? { status: "disconnected" }
      : { status: "disconnected", error: "Allow browser site data for Nagare, then run make open again." };
  }

  if (await connectBrowserSession(browserProof, ticket).catch(() => false)) {
    return { status: "connected", access: { browserProof } };
  }
  return ticket === undefined ? { status: "disconnected" }
    : { status: "disconnected", error: "Could not use this sign-in link. Run make open again for a new link." };
}

export function useOwnerConnection() {
  const [connection, setConnection] = useState<OwnerConnection>({ status: "checking" });
  const [draftToken, setDraftToken] = useState("");
  const initialConnection = useRef<Promise<OwnerConnection> | null>(null);

  useLayoutEffect(() => {
    let active = true;
    let latest: Promise<OwnerConnection>;
    const connect = (attempt: Promise<OwnerConnection>) => {
      latest = attempt;
      void attempt.catch((): OwnerConnection => ({ status: "disconnected", error: "Could not open the sign-in link. Run make open again." }))
        .then((result) => { if (active && latest === attempt) setConnection(result); });
    };
    // StrictMode can restart the effect after the fragment has been removed. Redeem it once.
    initialConnection.current ??= localOwnerConnection();
    connect(initialConnection.current);
    const reopen = () => {
      if (!window.location.hash.startsWith(TICKET_FRAGMENT)) return;
      setConnection({ status: "checking" });
      connect(localOwnerConnection());
    };
    window.addEventListener("hashchange", reopen);
    return () => { active = false; window.removeEventListener("hashchange", reopen); };
  }, []);

  const disconnect = useCallback(() => {
    setConnection({ status: "disconnected" });
    setDraftToken("");
  }, []);
  const invalidate = useCallback((message: string) => {
    setConnection({ status: "disconnected", error: message });
  }, []);

  const signIn = () => {
    if (draftToken.trim()) setConnection({ status: "connected", access: draftToken.trim() });
  };
  return { connection, draftToken, setDraftToken, signIn, disconnect, invalidate };
}

export function useOwnerDisconnect(access: BoardAccess, onDisconnect: () => void) {
  const [disconnecting, setDisconnecting] = useState(false);
  const [disconnectError, setDisconnectError] = useState(false);
  const disconnect = async () => {
    if (typeof access === "string") { onDisconnect(); return; }
    setDisconnecting(true);
    setDisconnectError(false);
    try {
      await disconnectBrowserSession(access.browserProof);
    } catch {
      setDisconnecting(false);
      setDisconnectError(true);
      return;
    }
    onDisconnect();
  };

  return { disconnect, disconnecting, disconnectError };
}
