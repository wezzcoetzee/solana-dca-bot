import type { PublicKey } from "@solana/web3.js";
import type { IPriceProvider, ITransactionRepository } from "../interfaces";
import type Calculator from "./calculator";
import type Notify from "./notify";
import { withRetry } from "./retry";
import type SolanaBot from "./solana-bot";
import { usdToUsdcLamports } from "./token-utils";

const MAX_ATTEMPTS = 5;

interface BotRunOptions {
  bot: Pick<SolanaBot, "buyAndTransferAsync" | "getWalletBalancesAsync">;
  prices: IPriceProvider;
  repository: ITransactionRepository;
  calculator: Calculator;
  notify: Notify;
  destinationWallet: PublicKey;
  buyingTokenAddress: PublicKey;
  sellingTokenAddress: PublicKey;
  usdAmount: number;
  tokenSymbol: string;
  tokenDecimals: number;
  tokenCoingeckoId: string;
  retryDelayMs?: number;
}

export function createBotRun({
  bot,
  prices,
  repository,
  calculator,
  notify,
  destinationWallet,
  buyingTokenAddress,
  sellingTokenAddress,
  usdAmount,
  tokenSymbol,
  tokenDecimals,
  tokenCoingeckoId,
  retryDelayMs = 10_000,
}: BotRunOptions): () => Promise<void> {
  async function execute(): Promise<void> {
    const { outAmount, swapTxSignature } = await bot.buyAndTransferAsync(
      buyingTokenAddress,
      sellingTokenAddress,
      usdToUsdcLamports(usdAmount),
      destinationWallet
    );

    const price = await prices.getPriceAsync(tokenCoingeckoId);

    await repository.insertTransactionAsync(
      destinationWallet.toString(),
      usdAmount,
      price,
      tokenSymbol
    );

    const { amountPurchased, ...balances } = await bot.getWalletBalancesAsync(
      destinationWallet,
      sellingTokenAddress,
      buyingTokenAddress,
      outAmount,
      tokenDecimals
    );

    const stats = await calculator.determineBotStatsAsync(
      destinationWallet.toString(),
      balances.buyTokenBalance,
      price
    );

    await notify.notifyAsync({
      transaction: {
        amountPurchased,
        tokenPrice: price,
        transactionSignature: swapTxSignature,
        usdAmountPurchased: usdAmount,
        tokenSymbol,
      },
      balances,
      stats,
    });

    console.log("🤖 Bot run completed successfully");
  }

  return async () => {
    try {
      await withRetry(execute, {
        maxAttempts: MAX_ATTEMPTS,
        delayMs: retryDelayMs,
        onRetry: (attempt) => console.log(`Retrying attempt ${attempt}`),
      });
    } catch (error) {
      console.error(`🤖 Bot run failed after ${MAX_ATTEMPTS} retries:`);
      console.error(error);
    }
  };
}
