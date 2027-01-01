import { describe, expect, test, afterEach } from "bun:test";
import { PublicKey, type Connection } from "@solana/web3.js";
import {
  createBotWallet,
  getSolanaBalanceAsync,
  getTokenBalanceAsync,
} from "../solana";

// Public BIP39 test vector; never holds funds.
const TEST_MNEMONIC =
  "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";
const TEST_WALLET = "HAgk14JpMQLgt6rVgv7cBQFJWFto5Dqxi472uT3DKpqk";
const USDC = new PublicKey("EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v");
const TOKEN_PROGRAM = new PublicKey("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
const TEST_WALLET_USDC_ATA = "5N3f1tj9v1vc5TUZ8S7mCAnVmjVKrfnzXWhxLaxyZAgt";

function tokenAccountData(amount: bigint): Uint8Array {
  const data = new Uint8Array(165);
  data.set(USDC.toBytes(), 0);
  data.set(new PublicKey(TEST_WALLET).toBytes(), 32);
  new DataView(data.buffer).setBigUint64(64, amount, true);
  data[108] = 1; // initialized
  return data;
}

function accountConnection(account: object | null, queried: string[] = []) {
  return {
    getAccountInfo: (pubkey: PublicKey) => {
      queried.push(pubkey.toBase58());
      return Promise.resolve(account);
    },
  } as unknown as Connection;
}

describe("solana utils", () => {
  const originalMnemonic = process.env.MNEMONIC;
  afterEach(() => {
    process.env.MNEMONIC = originalMnemonic;
  });

  test("createBotWallet derives the Solana wallet from the mnemonic", async () => {
    process.env.MNEMONIC = TEST_MNEMONIC;

    const wallet = await createBotWallet();

    expect(wallet.publicKey.toString()).toBe(TEST_WALLET);
  });

  test("createBotWallet rejects an invalid mnemonic", async () => {
    process.env.MNEMONIC = "not a valid mnemonic";

    await expect(createBotWallet()).rejects.toThrow("Invalid mnemonic phrase");
  });

  test("getSolanaBalanceAsync converts bigint lamports to SOL", async () => {
    process.env.MNEMONIC = TEST_MNEMONIC;
    const wallet = await createBotWallet();
    const connection = {
      getBalance: () => Promise.resolve(2_500_000_000n),
    } as unknown as Connection;

    expect(await getSolanaBalanceAsync(connection, wallet)).toBe(2.5);
  });

  test("getTokenBalanceAsync reads the associated token account", async () => {
    const queried: string[] = [];
    const connection = accountConnection(
      { data: tokenAccountData(123_456_789n), owner: TOKEN_PROGRAM },
      queried
    );

    const balance = await getTokenBalanceAsync(
      connection,
      new PublicKey(TEST_WALLET),
      USDC,
      6
    );

    expect(balance).toBe(123.456789);
    expect(queried).toEqual([TEST_WALLET_USDC_ATA]);
  });

  test("getTokenBalanceAsync throws when the token account is missing", async () => {
    await expect(
      getTokenBalanceAsync(accountConnection(null), new PublicKey(TEST_WALLET), USDC, 6)
    ).rejects.toThrow("not found");
  });

  test("getTokenBalanceAsync throws when the account is not a token account", async () => {
    const connection = accountConnection({
      data: tokenAccountData(1n),
      owner: new PublicKey("11111111111111111111111111111111"),
    });

    await expect(
      getTokenBalanceAsync(connection, new PublicKey(TEST_WALLET), USDC, 6)
    ).rejects.toThrow("not owned by the SPL Token program");
  });
});
