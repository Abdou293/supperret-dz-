/**
 * The vendor's Ed25519 PUBLIC key (raw 32 bytes, base64). Public by design: it can
 * only VERIFY licences, never create them.
 *
 * Empty until you run `npm run license:gen -- init`, which creates your private
 * key (kept OUTSIDE git, in tools/license-generator/keys/) and rewrites this file.
 * While empty, no licence can be accepted.
 */
export const LICENSE_PUBLIC_KEY_B64 = '';
