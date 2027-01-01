import {
  Connection,
  Keypair,
  VersionedTransaction,
  type TransactionError,
} from "@solana/web3.js";
import bip39 from "bip39";
import bs58 from "bs58";
import { derivePath } from "ed25519-hd-key";

// Public BIP39 test vector; never holds funds.
export const TEST_MNEMONIC =
  "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";

// Unsigned v0 transfer transaction from the test wallet (fixed blockhash).
export const UNSIGNED_TX =
  "AQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAACAAQABA/A2J2JGp1ud4zSe1CsV4jL2UY/CD1/NTx1k6B+b0lj3fowIh2C/3h3dzzLBfyCbgkLuUqrxMfrNiNDqLG0LBvIAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAOMy2vkvq+zotj/3pEAF5f39mvoVh1a2HFqV+QSzuNCBAQICAAEMAgAAADkwAAAAAAAAAA==";

export async function testWallet(): Promise<Keypair> {
  const seed = bip39.mnemonicToSeedSync(TEST_MNEMONIC).toString("hex");
  return Keypair.fromSeed(derivePath("m/44'/501'/0'/0'", seed).key);
}

const MS_PER_BLOCK = 2;
const BLOCKHASH_LIFETIME = 150;
const FINALITY_LAG = 32;
const SLOT_OFFSET = 1000;

const ON_CHAIN_ERROR: TransactionError = { InstructionError: [0, { Custom: 6001 }] };

interface SendOutcome {
  /** When the transaction lands. Left out, it never does. */
  landsAfterMs?: number;
  failsOnChain?: boolean;
  /** What the sender sees. Left out, the RPC answers with the signature. */
  response?: "preflight failure" | "connection lost";
}

/** A JSON-RPC node with its own clock: a block every 2 ms, so a transaction expires after 300 ms. */
export class FakeChain {
  sends: string[] = [];
  /** One per send, in order; later sends land at once. */
  outcomes: SendOutcome[] = [];
  statusesDown = false;
  /** How far behind the node answering status requests is. */
  statusLagBlocks = 0;

  private startedAt = Date.now();
  private landed = new Map<string, { height: number; err: TransactionError | null }>();
  private server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch: async (request, server) => {
      if (server.upgrade(request)) return undefined;
      const { id, method, params } = (await request.json()) as {
        id: string;
        method: string;
        params: unknown[];
      };
      return Response.json({ jsonrpc: "2.0", id, ...this.answer(method, params) });
    },
    websocket: {
      message(socket, message) {
        const { id } = JSON.parse(String(message)) as { id: string };
        socket.send(JSON.stringify({ jsonrpc: "2.0", id, result: 1 }));
      },
    },
  });

  connection = new Connection(`http://127.0.0.1:${this.server.port}`, {
    commitment: "confirmed",
    wsEndpoint: `ws://127.0.0.1:${this.server.port}`,
    confirmTransactionInitialTimeout: 50,
  });

  jupiterApi = {
    quoteGet: async () => ({ outAmount: "10000" }),
    swapPost: async () => {
      const transaction = VersionedTransaction.deserialize(Buffer.from(UNSIGNED_TX, "base64"));
      transaction.message.recentBlockhash = bs58.encode(
        crypto.getRandomValues(new Uint8Array(32))
      ) as typeof transaction.message.recentBlockhash;
      return {
        swapTransaction: Buffer.from(transaction.serialize()).toString("base64"),
        lastValidBlockHeight: this.height + BLOCKHASH_LIFETIME,
      };
    },
  };

  get height(): number {
    return 500 + Math.floor((Date.now() - this.startedAt) / MS_PER_BLOCK);
  }

  /** Swaps that spent money. */
  get purchases(): string[] {
    return [...this.landed].filter(([, { err }]) => err === null).map(([signature]) => signature);
  }

  /** Waits until nothing that was sent can still land. */
  async settle(): Promise<void> {
    await Bun.sleep((BLOCKHASH_LIFETIME + 10) * MS_PER_BLOCK);
  }

  async stop(): Promise<void> {
    await this.server.stop(true);
  }

  private answer(method: string, params: unknown[]): { result: unknown } | { error: unknown } {
    const { height } = this;
    const atHeight = (value: unknown) => ({
      result: { context: { slot: height + SLOT_OFFSET }, value },
    });

    switch (method) {
      case "getTokenAccountsByOwner":
        return atHeight([
          {
            pubkey: "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB",
            account: {
              data: ["", "base64"],
              executable: false,
              lamports: 1,
              owner: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA",
              rentEpoch: 0,
              space: 0,
            },
          },
        ]);
      case "sendTransaction":
        return this.receive(params[0] as string);
      case "getSignatureStatuses": {
        if (this.statusesDown) return { error: { code: -32603, message: "Internal error" } };
        const seenHeight = height - this.statusLagBlocks;
        const status = this.landed.get((params[0] as string[])[0]);
        const visible = status && status.height <= seenHeight;
        return {
          result: {
            context: { slot: seenHeight + SLOT_OFFSET },
            value: [
              visible
                ? {
                    slot: status.height + SLOT_OFFSET,
                    confirmations: 1,
                    err: status.err,
                    status: status.err ? { Err: status.err } : { Ok: null },
                    confirmationStatus: "confirmed",
                  }
                : null,
            ],
          },
        };
      }
      case "getEpochInfo": {
        const { commitment } = (params[0] ?? {}) as { commitment?: string };
        // The RPC client leaves out "finalized", the server's default.
        const blockHeight = height - (commitment === "confirmed" ? 0 : FINALITY_LAG);
        return {
          result: {
            absoluteSlot: blockHeight + SLOT_OFFSET,
            blockHeight,
            epoch: 1,
            slotIndex: 1,
            slotsInEpoch: 432000,
            transactionCount: 1,
          },
        };
      }
      default:
        return { error: { code: -32601, message: `Method not found: ${method}` } };
    }
  }

  private receive(base64: string): { result: unknown } | { error: unknown } {
    const { signatures } = VersionedTransaction.deserialize(Buffer.from(base64, "base64"));
    const signature = bs58.encode(signatures[0]);
    const { landsAfterMs, failsOnChain, response } =
      this.outcomes[this.sends.length] ?? { landsAfterMs: 0 };
    this.sends.push(signature);

    if (landsAfterMs !== undefined) {
      setTimeout(
        () =>
          this.landed.set(signature, {
            height: this.height,
            err: failsOnChain ? ON_CHAIN_ERROR : null,
          }),
        landsAfterMs
      );
    }
    if (response === "connection lost") {
      return { error: { code: -32603, message: "upstream connection lost" } };
    }
    if (response === "preflight failure") {
      return {
        error: {
          code: -32002,
          message: "Transaction simulation failed",
          data: { err: ON_CHAIN_ERROR, logs: ["Program log: slippage exceeded"] },
        },
      };
    }
    return { result: signature };
  }
}
