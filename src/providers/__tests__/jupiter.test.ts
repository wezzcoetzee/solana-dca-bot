import { describe, expect, test, mock } from "bun:test";
import { Keypair, PublicKey, type Connection } from "@solana/web3.js";
import bip39 from "bip39";
import { derivePath } from "ed25519-hd-key";
import JupiterSwapProvider from "../jupiter";

// Public BIP39 test vector; never holds funds.
const TEST_MNEMONIC =
  "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";

// Unsigned v0 transfer transaction from the test wallet (fixed blockhash).
const UNSIGNED_TX =
  "AQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAACAAQABA/A2J2JGp1ud4zSe1CsV4jL2UY/CD1/NTx1k6B+b0lj3fowIh2C/3h3dzzLBfyCbgkLuUqrxMfrNiNDqLG0LBvIAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAOMy2vkvq+zotj/3pEAF5f39mvoVh1a2HFqV+QSzuNCBAQICAAEMAgAAADkwAAAAAAAAAA==";
// The same transaction signed by @solana/web3.js v1 with the test wallet.
const SIGNED_TX_V1 =
  "Af4Flx7eu/lEC5x0HaF1v4HlILyRuC3gsbC+A3RBW5tasSALSx4itGtfWiq452ldmaWHwOlymkG29a+O9lB4kQiAAQABA/A2J2JGp1ud4zSe1CsV4jL2UY/CD1/NTx1k6B+b0lj3fowIh2C/3h3dzzLBfyCbgkLuUqrxMfrNiNDqLG0LBvIAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAOMy2vkvq+zotj/3pEAF5f39mvoVh1a2HFqV+QSzuNCBAQICAAEMAgAAADkwAAAAAAAAAA==";

async function testWallet(): Promise<Keypair> {
  const seed = bip39.mnemonicToSeedSync(TEST_MNEMONIC).toString("hex");
  return Keypair.fromSeed(derivePath("m/44'/501'/0'/0'", seed).key);
}

describe("JupiterSwapProvider", () => {
  test("should sign the swap transaction before sending it", async () => {
    // #given
    const wallet = await testWallet();
    const sendRawTransaction = mock((raw: Uint8Array) => {
      expect(raw).toBeInstanceOf(Uint8Array);
      return Promise.resolve("SIG");
    });
    const connection = {
      getTokenAccountsByOwner: mock(() =>
        Promise.resolve({
          value: [
            { pubkey: new PublicKey("Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB") },
          ],
        })
      ),
      sendRawTransaction,
      confirmTransaction: mock(() => Promise.resolve({ value: { err: null } })),
    } as unknown as Connection;
    const provider = new JupiterSwapProvider(connection, wallet, "test-key");
    const swapPost = mock(() => Promise.resolve({ swapTransaction: UNSIGNED_TX }));
    Object.assign(provider, {
      jupiterApi: {
        quoteGet: () => Promise.resolve({ outAmount: "777" }),
        swapPost,
      },
    });

    // #when
    const result = await provider.executeSwapAsync(
      "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
      "3NZ9JMVBmGAqocybic2c8LQCKQaFPnRZbF3HSKc7Wbx8",
      1000,
      "9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM",
      50
    );

    // #then
    expect(result).toEqual({ outAmount: "777", signature: "SIG" });
    expect(swapPost.mock.calls[0]).toMatchObject([
      {
        swapRequest: {
          userPublicKey: "HAgk14JpMQLgt6rVgv7cBQFJWFto5Dqxi472uT3DKpqk",
          destinationTokenAccount: "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB",
        },
      },
    ]);
    const sent = sendRawTransaction.mock.calls[0][0];
    expect(Buffer.from(sent).toString("base64")).toBe(SIGNED_TX_V1);
  });
});
