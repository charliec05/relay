// Maintainer utility for the Relay preview channel. Private material stays in Keychain.
import CryptoKit
import Foundation
import Security

func stop(_ message: String) -> Never {
    FileHandle.standardError.write(Data((message + "\n").utf8))
    exit(1)
}
let command = CommandLine.arguments.last!
guard ["init", "public", "sign"].contains(command) else { stop("Choose init, public or sign.") }
let query: [String: Any] = [
    kSecClass as String: kSecClassGenericPassword,
    kSecAttrService as String: "io.relayagents.preview.signing.v1",
    kSecAttrAccount as String: "charliec05/relay",
    kSecAttrSynchronizable as String: false
]
var item: CFTypeRef?
let result = SecItemCopyMatching(query.merging([kSecReturnData as String: true]) { _, v in v } as CFDictionary, &item)
let key: Curve25519.Signing.PrivateKey
if result == errSecItemNotFound && command == "init" {
    key = Curve25519.Signing.PrivateKey()
    var record = query
    record[kSecAttrLabel as String] = "Relay desktop preview signing key"
    record[kSecValueData as String] = key.rawRepresentation
    let status = SecItemAdd(record as CFDictionary, nil)
    guard status == errSecSuccess else { stop("Keychain could not save the signing key (\(status)).") }
} else {
    guard result == errSecSuccess, let data = item as? Data else {
        stop("No accessible Relay preview key in this login Keychain (\(result)).")
    }
    key = try Curve25519.Signing.PrivateKey(rawRepresentation: data)
}
if command == "sign" {
    let bytes = FileHandle.standardInput.readDataToEndOfFile()
    guard !bytes.isEmpty, bytes.count < 16384 else { stop("Expected a small release manifest.") }
    print(try key.signature(for: bytes).base64EncodedString())
} else {
    // RFC 8410 SubjectPublicKeyInfo for an Ed25519 public key.
    let prefix = Data([0x30, 0x2a, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x03, 0x21, 0x00])
    print((prefix + key.publicKey.rawRepresentation).base64EncodedString())
}
