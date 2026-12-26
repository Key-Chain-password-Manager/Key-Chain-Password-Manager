/**
 * Fixed wake signal used by the browser extension to ask Key-Chain to come to
 * the foreground (or show the existing unlock window). It deliberately carries
 * no credentials, tokens, or user data: URLs are visible to the OS and browser.
 */
const WAKE_URL = 'keychain://wake';
const WAKE_PATTERN = /^keychain:\/\/wake\/?$/i;

function isWakeArgument(value) {
  return typeof value === 'string' && WAKE_PATTERN.test(value.trim());
}

function hasWakeRequest(argv) {
  return Array.isArray(argv) && argv.some(isWakeArgument);
}

module.exports = {
  WAKE_URL,
  isWakeArgument,
  hasWakeRequest,
};
