// slippi-js uses UTF-8 for IDs and Shift_JIS for player names and connect codes.
// Use the host's decoders so the plugin bundle doesn't need Node's stream module.
const decoders = new Map();
export default {
  decode(bytes, encoding) {
    if (!decoders.has(encoding)) decoders.set(encoding, new TextDecoder(encoding));
    return decoders.get(encoding).decode(bytes);
  }
};
