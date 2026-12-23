/**
 * Protected-file masking review.
 */
import { requestJson } from "./openwork-server.transport";
import type { MaskedExtraTermsResult, MaskedReview } from "./openwork-server.types";
import type { OpenworkClientContext } from "./openwork-server.client-context";

export function createPrivacyApi(ctx: OpenworkClientContext) {
  const { baseUrl, token, hostToken } = ctx;
  return {
    // What a protect operation masked, for the pre-analysis review dialog.
    getMaskedReview: (workspaceId: string, sessionId: string, operationId: string) =>
      requestJson<MaskedReview>(
        baseUrl,
        `/workspace/${encodeURIComponent(workspaceId)}/privacy/masked-review`,
        { token, hostToken, method: "POST", body: { sessionId, operationId }, timeoutMs: 15_000 },
      ),
    // Mask additional user-supplied words in an already-masked file.
    maskExtraTerms: (workspaceId: string, sessionId: string, operationId: string, terms: string[]) =>
      requestJson<MaskedExtraTermsResult>(
        baseUrl,
        `/workspace/${encodeURIComponent(workspaceId)}/privacy/masked-extra-terms`,
        { token, hostToken, method: "POST", body: { sessionId, operationId, terms }, timeoutMs: 30_000 },
      ),
  };
}
