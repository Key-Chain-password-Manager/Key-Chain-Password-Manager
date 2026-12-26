const { validateCredentialInput } = require('../utils/validation');
const {
  createExtensionToken,
  listExtensionTokens,
  revokeExtensionToken,
  getExtensionStatus,
  requestDesktopWake,
  saveExtensionCredential,
  matchExtensionCredentials,
  updateExtensionCredential,
} = require('../services/extension.service');

async function createToken(req, res) {
  const result = await createExtensionToken(req.body || {});
  res.status(201).json(result);
}

async function listTokens(req, res) {
  res.status(200).json(await listExtensionTokens());
}

async function revokeToken(req, res) {
  await revokeExtensionToken(req.params.id);
  res.status(204).send();
}

async function status(req, res) {
  res.status(200).json(getExtensionStatus());
}

async function wake(req, res) {
  res.status(200).json(requestDesktopWake());
}

async function saveCredential(req, res) {
  const input = validateCredentialInput(req.body);
  const credential = await saveExtensionCredential(input);
  res.status(201).json(credential);
}

async function matchCredentials(req, res) {
  res.status(200).json(await matchExtensionCredentials(req.body || {}));
}

async function updateCredential(req, res) {
  const credential = await updateExtensionCredential(req.params.id, req.body || {});
  res.status(200).json(credential);
}

module.exports = {
  createToken,
  listTokens,
  revokeToken,
  status,
  wake,
  saveCredential,
  matchCredentials,
  updateCredential,
};
