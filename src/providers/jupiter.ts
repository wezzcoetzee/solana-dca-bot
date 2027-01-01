import {
  Connection,
  Keypair,
  PublicKey,
  VersionedTransaction,
} from "@solana/web3.js";
import { createJupiterApiClient } from "@jup-ag/api";
import { sleep } from "bun";
import bs58 from "bs58";
import type { ISwapProvider, SwapResult } from "../interfaces";
import { Config } from "../utils/config";

const BLOCKHASH_LIFETIME_BLOCKS = 150n;

export default class JupiterSwapProvider implements ISwapProvider {
  private jupiterApi: ReturnType<typeof createJupiterApiClient>;

  constructor(
    private connection: Connection,
    private wallet: Keypair,
    apiKey: string,
    private timing = { pollMs: 2_000, unresolvedAlertMs: 5 * 60_000 }
  ) {
    this.jupiterApi = createJupiterApiClient({
      basePath: "https://public.jupiterapi.com",
      headers: { "x-api-key": apiKey },
    });
  }

  async executeSwapAsync(
    inputMint: string,
    outputMint: string,
    amount: number,
    destinationWallet: string,
    slippageBps: number,
    onUnresolved: (signature: string) => void
  ): Promise<SwapResult> {
    const quote = await this.jupiterApi.quoteGet({
      inputMint,
      outputMint,
      amount,
      slippageBps,
    });

    if (!quote) throw new Error("No quote found for swap");

    const destinationPubkey = new PublicKey(destinationWallet);
    const outputMintPubkey = new PublicKey(outputMint);

    const tokenAccounts = await this.connection.getTokenAccountsByOwner(
      destinationPubkey,
      { mint: outputMintPubkey }
    );

    if (tokenAccounts.value.length === 0) {
      throw new Error(
        "Destination wallet has no token account for the target token - create one first"
      );
    }

    const destinationTokenAccount = tokenAccounts.value[0].pubkey;

    const swapResponse = await this.jupiterApi.swapPost({
      swapRequest: {
        quoteResponse: quote,
        userPublicKey: this.wallet.publicKey.toString(),
        wrapAndUnwrapSol: false,
        destinationTokenAccount: destinationTokenAccount.toString(),
      },
    });

    const swapTransactionBytes = new Uint8Array(
      Buffer.from(swapResponse.swapTransaction, "base64")
    );
    const swapTransaction = VersionedTransaction.deserialize(swapTransactionBytes);
    await swapTransaction.sign([this.wallet]);

    const signature = bs58.encode(swapTransaction.signatures[0]);

    // Jupiter's expiry height comes from another node. A blockhash that exists
    // now cannot outlive this bound, so a wrong value there cannot end the wait early.
    const { blockHeight } = await this.connection.getEpochInfo("confirmed");
    const ownBound = blockHeight + BLOCKHASH_LIFETIME_BLOCKS;
    const jupiterBound = BigInt(swapResponse.lastValidBlockHeight);
    const lastValidBlockHeight = jupiterBound > ownBound ? jupiterBound : ownBound;

    const alertTimer = setTimeout(
      () => onUnresolved(signature),
      this.timing.unresolvedAlertMs
    );
    try {
      console.log(`Sending swap transaction: ${signature}`);
      try {
        await this.connection.sendRawTransaction(swapTransaction.serialize(), {
          skipPreflight: false,
        });
      } catch (error) {
        // An error is no proof that nothing was sent: the answer can get lost, and
        // RPC services pass a transaction to several nodes. Only the chain knows.
        console.error(`Sending ${signature} failed, checking if it landed anyway:`, error);
      }
      await this.waitUntilLandedAsync(signature, lastValidBlockHeight);
    } finally {
      clearTimeout(alertTimer);
    }

    console.log(
      `✅ Swap transaction confirmed: ${Config.blockchainExplorer.txUrl}/${signature}`
    );

    return { outAmount: quote.outAmount, signature };
  }

  /**
   * Returns once the transaction succeeded, and throws only once it is known to
   * have failed or expired. While neither is known it keeps asking, because
   * the caller may buy again after an error.
   */
  private async waitUntilLandedAsync(
    signature: string,
    lastValidBlockHeight: bigint
  ): Promise<void> {
    for (;;) {
      const outcome = await this.getOutcomeAsync(signature, lastValidBlockHeight).catch(
        (error) => {
          console.error(`Could not check swap ${signature}, trying again:`, error);
          return "unknown" as const;
        }
      );
      if (outcome === "landed") return;
      if (outcome !== "unknown") throw new Error(`Swap ${signature} ${outcome}`);
      await sleep(this.timing.pollMs);
    }
  }

  private async getOutcomeAsync(
    signature: string,
    lastValidBlockHeight: bigint
  ): Promise<"landed" | "failed on chain" | "expired" | "unknown"> {
    // Read the height first, so that a missing status is newer than the height.
    const finalized = await this.connection.getEpochInfo("finalized");
    const { context, value: status } = await this.connection.getSignatureStatus(
      signature,
      { searchTransactionHistory: true }
    );

    if (
      status?.confirmationStatus === "confirmed" ||
      status?.confirmationStatus === "finalized"
    ) {
      return status.err ? "failed on chain" : "landed";
    }

    // A load-balanced RPC can answer the two calls from different nodes, and a
    // node that lags behind has simply not seen the transaction yet.
    const isStatusCurrent = BigInt(context.slot) >= finalized.absoluteSlot;
    if (!status && isStatusCurrent && finalized.blockHeight > lastValidBlockHeight) {
      return "expired";
    }
    return "unknown";
  }
}
