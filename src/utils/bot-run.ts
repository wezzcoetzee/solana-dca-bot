import type { PublicKey } from "@solana/web3.js";
import type { IPriceProvider, ITransactionRepository } from "../interfaces";
import type Calculator from "./calculator";
import { Config } from "./config";
import type Notify from "./notify";
import { withRetry } from "./retry";
import type SolanaBot from "./solana-bot";
import { lamportsToToken, usdToUsdcLamports } from "./token-utils";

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
  let running = false;

  const retry = <T>(step: () => Promise<T>) =>
    withRetry(step, {
      maxAttempts: MAX_ATTEMPTS,
      delayMs: retryDelayMs,
      onRetry: (attempt) => console.log(`Retrying attempt ${attempt}`),
    });

  async function alert(message: string): Promise<void> {
    console.error(`⚠️ ${message}`);
    await retry(() => notify.alertAsync(message)).catch(() =>
      console.error("The alert above could not be sent to Telegram")
    );
  }

  async function getPrice(amountPurchased: number): Promise<number> {
    try {
      return await retry(() => prices.getPriceAsync(tokenCoingeckoId));
    } catch {
      console.error("No market price available, using the price paid");
      return usdAmount / amountPurchased;
    }
  }

  async function execute(): Promise<void> {
    const { outAmount, swapTxSignature } = await retry(() =>
      bot.buyAndTransferAsync(
        buyingTokenAddress,
        sellingTokenAddress,
        usdToUsdcLamports(usdAmount),
        destinationWallet,
        (signature) =>
          void alert(
            `Cannot tell yet if this swap went through. Still checking, and nothing else will be bought until it is clear.\n${Config.blockchainExplorer.txUrl}/${signature}`
          )
      )
    );

    const wallet = destinationWallet.toString();
    const amountPurchased = lamportsToToken(outAmount, tokenDecimals);
    const purchase = `${amountPurchased} ${tokenSymbol} for $${usdAmount}`;
    console.log(`Bought ${purchase} in ${swapTxSignature}`);

    const price = await getPrice(amountPurchased);

    try {
      await retry(() =>
        repository.insertTransactionAsync(
          swapTxSignature,
          wallet,
          usdAmount,
          price,
          tokenSymbol
        )
      );
    } catch {
      await alert(
        `Bought ${purchase}, but the database record could not be saved. Add it by hand:\nid: ${swapTxSignature}\ndate: ${new Date().toISOString()}\nwallet: ${wallet}\namount: $${usdAmount}\ntoken price: $${price}\nsymbol: ${tokenSymbol}`
      );
      return;
    }

    try {
      const { balances, stats } = await retry(async () => {
        const { gasTokenBalance, sellTokenBalance, buyTokenBalance } =
          await bot.getWalletBalancesAsync(
            destinationWallet,
            sellingTokenAddress,
            buyingTokenAddress,
            outAmount,
            tokenDecimals
          );
        return {
          balances: { gasTokenBalance, sellTokenBalance, buyTokenBalance },
          stats: await calculator.determineBotStatsAsync(wallet, buyTokenBalance, price),
        };
      });

      await retry(() =>
        notify.notifyAsync({
          transaction: {
            amountPurchased,
            tokenPrice: price,
            transactionSignature: swapTxSignature,
            usdAmountPurchased: usdAmount,
            tokenSymbol,
          },
          balances,
          stats,
        })
      );
    } catch {
      await alert(
        `Bought ${purchase} and saved it, but the full report failed.\n${Config.blockchainExplorer.txUrl}/${swapTxSignature}`
      );
      return;
    }

    console.log("🤖 Bot run completed successfully");
  }

  return async () => {
    if (running) {
      console.warn("🤖 Skipping this run: the previous one is still going");
      return;
    }
    running = true;
    try {
      await execute();
    } catch (error) {
      console.error(`🤖 Nothing was bought after ${MAX_ATTEMPTS} attempts:`);
      console.error(error);
    } finally {
      running = false;
    }
  };
}
