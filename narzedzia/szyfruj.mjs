// node szyfruj.mjs <klucz publiczny z workflow> <accounts.csv>: wypisuje zaszyfrowana liste dla usun.mjs. Uruchamiac u siebie, pliku z lista nie dodawac do repo.
import fs from "node:fs";
import { createCipheriv, createPublicKey, diffieHellman, generateKeyPairSync, hkdfSync, randomBytes } from "node:crypto";
import { deflateRawSync } from "node:zlib";

/** ids rosnaco: wysylamy roznice, bo pole workflow ma najwyzej 65 535 znakow. */
export function seal(ids, key) {
    const { publicKey, privateKey } = generateKeyPairSync("x25519"), mine = publicKey.export({ format: "der", type: "spki" });
    const shared = diffieHellman({ privateKey, publicKey: createPublicKey({ key: Buffer.from(key, "base64"), format: "der", type: "spki" }) });
    const iv = randomBytes(12), cipher = createCipheriv("aes-256-gcm", Buffer.from(hkdfSync("sha256", shared, mine, "wot-thresholds usun", 32)), iv);
    const body = Buffer.concat([cipher.update(deflateRawSync(ids.map((id, i) => id - (ids[i - 1] || 0)).join(","), { level: 9 })), cipher.final()]);
    return Buffer.concat([mine, iv, cipher.getAuthTag(), body]).toString("base64");
}

if (process.argv[1]?.endsWith("szyfruj.mjs")) {
    const ids = fs.readFileSync(process.argv[3], "utf8").split(/\s+/).filter((v) => /^\d+$/.test(v)).sort((a, b) => a - b);
    process.stdout.write(seal(ids, process.argv[2]));
}
