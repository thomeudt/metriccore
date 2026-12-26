const { createHash, generateKeyPairSync, randomBytes, sign } = require("node:crypto");

function lengthPrefix(major, length) {
  if (length < 24) return Buffer.from([(major << 5) | length]);
  if (length < 256) return Buffer.from([(major << 5) | 24, length]);
  if (length < 65536) {
    const bytes = Buffer.alloc(3);
    bytes[0] = (major << 5) | 25;
    bytes.writeUInt16BE(length, 1);
    return bytes;
  }
  throw new Error("Synthetic CBOR value is too large.");
}

function encode(value) {
  if (Number.isSafeInteger(value)) {
    return value >= 0 ? lengthPrefix(0, value) : lengthPrefix(1, -1 - value);
  }
  if (typeof value === "string") {
    const bytes = Buffer.from(value);
    return Buffer.concat([lengthPrefix(3, bytes.length), bytes]);
  }
  if (Buffer.isBuffer(value)) return Buffer.concat([lengthPrefix(2, value.length), value]);
  if (value instanceof Map) {
    return Buffer.concat([lengthPrefix(5, value.size),
      ...[...value].flatMap(([key, item]) => [encode(key), encode(item)])]);
  }
  throw new Error("Unsupported synthetic CBOR value.");
}

function syntheticAuthenticator(origin) {
  const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const key = publicKey.export({ format: "jwk" });
  const id = randomBytes(32);
  let userHandle, counter = 0;
  const hash = (data) => createHash("sha256").update(data).digest();
  const data = (type, challenge) => Buffer.from(JSON.stringify({ type, challenge, origin, crossOrigin: false }));
  const authData = (rpId, flags, count) => {
    const counterBytes = Buffer.alloc(4);
    counterBytes.writeUInt32BE(count);
    return Buffer.concat([hash(rpId), Buffer.from([flags]), counterBytes]);
  };
  const descriptor = { id: id.toString("base64url"), rawId: id.toString("base64url"),
    type: "public-key", clientExtensionResults: { credProps: { rk: true } } };
  return {
    register(options) {
      userHandle = options.user.id;
      const credentialKey = encode(new Map([[1, 2], [3, -7], [-1, 1],
        [-2, Buffer.from(key.x, "base64url")], [-3, Buffer.from(key.y, "base64url")]]));
      const idLength = Buffer.alloc(2);
      idLength.writeUInt16BE(id.length);
      const authenticatorData = Buffer.concat([authData(options.rp.id, 0x45, counter),
        Buffer.alloc(16), idLength, id, credentialKey]);
      const attestation = encode(new Map([["fmt", "none"], ["authData", authenticatorData], ["attStmt", new Map()]]));
      return { ...descriptor, response: {
        clientDataJSON: data("webauthn.create", options.challenge).toString("base64url"),
        attestationObject: attestation.toString("base64url"), transports: ["internal"],
      } };
    },
    authenticate(options) {
      if (!userHandle) throw new Error("Synthetic authenticator is not registered.");
      const clientData = data("webauthn.get", options.challenge);
      const authenticatorData = authData(options.rpId, 0x05, ++counter);
      const signature = sign("sha256", Buffer.concat([authenticatorData, hash(clientData)]), privateKey);
      return { ...descriptor, clientExtensionResults: {}, response: {
        clientDataJSON: clientData.toString("base64url"), authenticatorData: authenticatorData.toString("base64url"),
        signature: signature.toString("base64url"), userHandle,
      } };
    },
  };
}

module.exports = { syntheticAuthenticator };
