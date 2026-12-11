# Security Summary

**Reviewed Files**: 118
**Issues Resolved**: 4

### Issues Resolved
| Area | File | Line | What Was Happening | Impact | Status | How It Was Fixed |
|---|---|---|---|---|---|---|
| Unbounded / Null JSON Request Body Handling | `api/puzzle-pool.ts` | 219 | `POST /api/puzzle-pool` parsed arbitrary-size JSON and read `requestBody.startCode` without checking that the parsed value was a non-null plain object, so sending `null` triggered an unhandled 500 error and large bodies were parsed unboundedly. | Medium | Fixed | Added a 2 KB `MAX_BODY_BYTES` size guard and verified the parsed payload is a non-null plain JSON object before accessing `startCode`, returning HTTP 400 otherwise. |
| Unsafe Dynamic Link & Download Filename | `src/components/admin/QrCodeModal.tsx` | 43, 367, 506 | Custom QR payloads were rendered directly inside `<a href={fullUrl}>` without protocol validation (allowing `javascript:` or `data:` links), and `item.code` was interpolated directly into `a.download`. | Medium | Fixed | Added `getSafeQrExternalHref` to enforce `http://` / `https://` schemes before rendering an external `<a>` link (disabling the button otherwise) and added `sanitizeQrDownloadSlug` for PNG download filenames. |
| Stale Revoked Admin Session Token After Password Rotation | `src/services/gameBackend.ts`, `src/components/admin/AdminAccountsPanel.tsx`, `src/components/admin/AdminDashboard.tsx` | 4811, 93, 2293 | Updating the signed-in admin's own password revoked their server-side `adm_` session token immediately, but `AdminAccountsPanel` triggered `loadAdmins()` with the stale `adm_` token before `verifyAdminCredentials` completed, and `getStoredAdminCredentials` forwarded that stale `adm_` override instead of the active credential. | Medium | Fixed | Filtered out stale `adm_` overrides in `getStoredAdminCredentials` once `activeAdminCredentials.sessionToken` is cleared, returned the `verifyAdminCredentials` promise from `onSelfPasswordChanged`, and awaited token rotation prior to `loadAdmins()`. |
| Stale Session Credentials on Queued Registration Retry | `src/services/gameBackend.ts` | 2896, 3078 | Pending/failed IndexedDB registration records could retry `sync_registration_record` using an outdated or empty `reg.sessionId` / `reg.sessionToken` after the team re-authenticated on the same device. | Low | Fixed | Resolved live `activeTeamSessionIds` and `activeTeamSessionTokens` first in `dispatchRegistrationRecordToSupabase` and populated `sessionToken` fallback in `submitAndSyncRegistration`. |

### Safeguards Verified
| Area | File | How It's Protected |
|---|---|---|
| Database Access & Privilege Isolation | `supabase/schema.sql` | Strict Row-Level Security blocks direct anonymous table reads/writes on sensitive tables; all auth, scoring, registration, catalog, and admin operations execute through locked-down `SECURITY DEFINER` RPCs with explicit `REVOKE ALL` / `GRANT EXECUTE` controls. |
| Credential Hashing & Digests | `supabase/schema.sql` | Admin passwords and team security keys use `pgcrypto` bcrypt hashes; puzzle answers and start codes are verified via normalized SHA-256 digests (`answer_digest`, `start_code_digest`) without exposing secrets in starter packs. |
| Single-Device Share Lock & Session Tokens | `supabase/schema.sql`, `src/services/gameBackend.ts` | Team sign-ins bind a unique `sessionId` and cryptographic `sessionToken` (`SHA-256` digest stored server-side) and enforce device lock checks on protected state syncs. |
| Edge Caching & Request Validation | `api/starter-pack.ts`, `api/puzzle-pool.ts`, `api/restore-state.ts` | Validates query/body parameters and Bearer session tokens before forwarding to Supabase, strips private fields on basic restores, enforces `X-Content-Type-Options: nosniff`, preserves negative `EXITT`/repeat scores safely, and applies strict `no-store` headers on authenticated responses. |
| CSV Import/Export Safety | `src/utils/catalogSpreadsheet.ts` | Neutralizes spreadsheet formula prefixes (`=`, `+`, `-`, `@`, `\t`, `\r`) when exporting CSVs and validates imported rows. |
| Framing & DOM Sinks | `vercel.json`, `src/components/overlays/MemePlayerOverlay.tsx`, `src/components/admin/AdminCreatorPanel.tsx` | Enforces `X-Frame-Options: DENY` aligned with `frame-ancestors 'none'`, constructs DOM nodes safely without raw HTML injection, and validates external URLs with `^https?://`. |
| Dependency Security | `package.json`, `package-lock.json` | Audited workspace production and development dependencies (`npm audit`) with 0 vulnerabilities found. |

---

## PoC Verification

### Unbounded / Null JSON Request Body on `/api/puzzle-pool`

#### Summary
| Field | Value |
|---|---|
| Issue Type | Missing Request Body Size & Type Validation |
| Impact | Medium |
| Affected File | `api/puzzle-pool.ts:219` |
| Test Scenario | `POST /api/puzzle-pool?rootId=1&epoch=1&v=1` sent with JSON `null`, `[]`, or a >2 KB payload. |

#### How It Was Fixed
Read raw body text first with a 2 KB (`MAX_BODY_BYTES = 2048`) ceiling and verify `parsed` is a non-null plain object (`!parsed || typeof parsed !== 'object' || Array.isArray(parsed)`) before reading `startCode`.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | Request with `null`, `[]`, or >2 KB body arrives at `handler` in `api/puzzle-pool.ts`. | Enters body validation at lines 219–239 |
| 2 | `rawBody.length > MAX_BODY_BYTES` or plain-object check catches invalid payloads before `requestBody.startCode`. | Returns HTTP 400 JSON error |
| 3 | Final result | **Handled Safely** |

#### Conclusion
**Fix Verified** - Malformed, non-object, and oversized JSON bodies cleanly return HTTP 400 without crashing or consuming excessive edge memory.

---

### Unsafe Custom QR Link Scheme and Filename Sanitization

#### Summary
| Field | Value |
|---|---|
| Issue Type | Unsafe Dynamic `href` Scheme & Unsanitized Download Slug |
| Impact | Medium |
| Affected File | `src/components/admin/QrCodeModal.tsx:43`, `src/components/admin/QrCodeModal.tsx:367`, `src/components/admin/QrCodeModal.tsx:506` |
| Test Scenario | A `CUSTOM` QR modal item is opened with `customUrl: "javascript:alert(1)"` and `code: "../../evil/qr"`, then inspected for clickable `<a>` links and download filename resolution. |

#### How It Was Fixed
Added `getSafeQrExternalHref(url)` to verify that `fullUrl` strictly matches `^https?://i`, rendering a disabled non-anchor `<button>` (`Invalid Link`) when validation fails, and added `sanitizeQrDownloadSlug(code)` to strip unsafe path/filename characters before setting `a.download`.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | `QrCodeModal` receives `item` (`kind: 'CUSTOM'`, `customUrl: "javascript:alert(1)"`, `code: "../../evil/qr"`). | `buildQrPayload(item, 'URL')` returns `"javascript:alert(1)"`. |
| 2 | `safeFullHref` runs `getSafeQrExternalHref(fullUrl)` at `src/components/admin/QrCodeModal.tsx:43,310`. | Rejects non-HTTP(S) scheme and returns `null`. |
| 3 | Render branch at `src/components/admin/QrCodeModal.tsx:506` checks `safeFullHref`. | Renders a disabled `<button disabled>` instead of `<a href="javascript:...">` (**Handled Safely**). |
| 4 | Clicking PNG download runs `sanitizeQrDownloadSlug(item.code)` at `src/components/admin/QrCodeModal.tsx:48,367`. | Normalizes `a.download` to `"pykachu_qr_evil_qr.png"` (**Handled Safely**). |

#### Conclusion
**Fix Verified** - Custom QR payloads cannot create clickable `javascript:` or `data:` links, and downloaded PNG filenames cannot contain path separators or special characters.

---

### Stale Revoked Admin Bearer Token After Self-Password Rotation

#### Summary
| Field | Value |
|---|---|
| Issue Type | Stale Credential Override After Token Revocation |
| Impact | Medium |
| Affected File | `src/services/gameBackend.ts:4811`, `src/components/admin/AdminAccountsPanel.tsx:93`, `src/components/admin/AdminDashboard.tsx:2293` |
| Test Scenario | Signed-in admin updates their own password via `AdminAccountsPanel`, which triggers `DELETE FROM public.admin_sessions` on the server while `AdminDashboard` state still holds the revoked `adm_...` token prop during the immediate `loadAdmins()` call. |

#### How It Was Fixed
Updated `getStoredAdminCredentials` in `src/services/gameBackend.ts` to ignore stale `adm_` overrides whenever `activeAdminCredentials.sessionToken` has been cleared, falling back to the updated password (or freshly rotated session token). Returned the `verifyAdminCredentials` promise from `onSelfPasswordChanged` in `AdminDashboard.tsx` and awaited it in `AdminAccountsPanel.tsx` before calling `loadAdmins()`.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | `adminUpsertAdmin` completes a self-password update at `src/services/gameBackend.ts:6174-6180`. | Clears `activeAdminCredentials.sessionToken` and sets `activeAdminCredentials.password = cleanTargetPass`. |
| 2 | `AdminAccountsPanel` awaits `onSelfPasswordChanged(pass)` at line `93` / `128`, returning `verifyAdminCredentials(...)` from `AdminDashboard.tsx:2293`. | Issues a new `adm_...` session token on the server and updates both `activeAdminCredentials` and React state before proceeding. |
| 3 | `loadAdmins()` calls `adminListAdmins(adminKey)` -> `getStoredAdminCredentials(adminKey)` at `src/services/gameBackend.ts:4798-4818`. | Even if React passes an older `adm_` prop during re-render, line `4806` returns the live rotated `sessionToken` (or line `4811` drops stale `adm_` overrides so `activeAdminCredentials.password` is used) (**Handled Safely**). |

#### Conclusion
**Fix Verified** - Self-password updates seamlessly rotate the active server session token and never forward revoked `adm_` tokens to subsequent admin RPCs.

---

### Queued Registration Sync With Stale or Empty Session Credentials

#### Summary
| Field | Value |
|---|---|
| Issue Type | Outdated Session Token/ID on Offline Queue Retry |
| Impact | Low |
| Affected File | `src/services/gameBackend.ts:2896`, `src/services/gameBackend.ts:3078` |
| Test Scenario | A registration record queued in IndexedDB while offline (or before re-authentication updated `activeTeamSessionTokens` / `activeTeamSessionIds`) is retried by `retryPendingRegistrations`. |

#### How It Was Fixed
Updated `dispatchRegistrationRecordToSupabase` to prefer live `activeTeamSessionIds.get(cleanTid)` and `activeTeamSessionTokens.get(cleanTid)` over stored `reg.sessionId` / `reg.sessionToken` unless an explicit token override is provided, and added `activeTeamSessionTokens` fallback in `submitAndSyncRegistration`.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | `retryPendingRegistrations` loads a queued `CachedRegistrationRecord` and calls `dispatchRegistrationRecordToSupabase(reg, prog)`. | Enters registration RPC dispatch at `src/services/gameBackend.ts:2883`. |
| 2 | Lines `2896-2902` resolve `effectiveSessionId` and `effectiveSessionToken` using `String(reg.tid || '').trim().toUpperCase()`. | Live `activeTeamSessionIds` and `activeTeamSessionTokens` supersede older stored session values. |
| 3 | `client.rpc('sync_registration_record', ...)` executes with `p_session_id: effectiveSessionId` and `p_session_token: effectiveSessionToken`. | Server `_assert_team_session` validates the active session instead of failing on stale queued credentials (**Handled Safely**). |

#### Conclusion
**Fix Verified** - Queued registration retries authenticate cleanly with the team's active device session rather than failing with stale offline credentials.
