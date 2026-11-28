import { GOOGLE_TERMS_MESSAGE, isGoogleTermsDenial } from "./googleTermsDenial.ts";
import { getRegisteredConnectionStore } from "../utils/registeredConnectionStore.ts";
import { readResponseTextWithinCap } from "../utils/responseBodyCap.ts";

// A failed write must not reopen this connection while the database recovers.
const pendingWrites = new Set<string>();

export function googleTermsTransport(provider: string, connectionId?: string) {
  let denied = false;
  const store = () => getRegisteredConnectionStore();

  function persist() {
    if (!connectionId) return;
    pendingWrites.add(connectionId);
    try {
      const save = store()?.disableGoogleTermsAccount;
      if (save) {
        save(connectionId);
        pendingWrites.delete(connectionId);
      }
    } catch {
      // Retry the local write before the next send.
    }
  }

  function stopped() {
    if (connectionId && pendingWrites.has(connectionId)) {
      persist();
      return true;
    }
    return denied || Boolean(connectionId && store()?.isGoogleTermsAccountDisabled?.(connectionId));
  }

  async function send(fetchResponse: () => Promise<Response>): Promise<Response> {
    if (stopped()) {
      return Response.json(
        { error: { code: 403, message: GOOGLE_TERMS_MESSAGE } },
        { status: 403 }
      );
    }
    const response = await fetchResponse();
    if (response.status === 403) {
      const text = await readResponseTextWithinCap(response.clone(), 128 * 1024).catch(() => "");
      if (isGoogleTermsDenial(provider, 403, text)) {
        denied = true;
        persist();
      }
    }
    return response;
  }
  const guardedFetch: typeof fetch = (url, init) => send(() => fetch(url, init));
  return { stopped, send, fetch: guardedFetch };
}
