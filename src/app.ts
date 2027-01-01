import { PublicKey } from "@solana/web3.js";
import * as schedule from "node-schedule";
import * as dotenv from "dotenv";
import DatabaseProvider from "./providers/database";
import CoinGeckoProvider from "./providers/coingecko";
import TelegramProvider from "./providers/telegram";
import { uptimeLogger } from "./utils/logger";
import Bot from "./utils/solana-bot";
import Notify from "./utils/notify";
import Calculator from "./utils/calculator";
import { createBotRun } from "./utils/bot-run";

dotenv.config();

const VERSION = "1.1.0";
console.log("\x1b[31m===== STARTING ======\x1b[0m");
console.log(new Date());
console.log("\x1b[31m===== Version ======\x1b[0m");
console.log(VERSION);
console.log("");

const destinationWallet = new PublicKey(process.env.DEST_WALLET || "");
const buyingTokenAddress = new PublicKey(process.env.TARGET_TOKEN_ADDRESS || "");
const sellingTokenAddress = new PublicKey(process.env.USDC_ADDRESS || "");
const targetTokenSymbol = process.env.TARGET_TOKEN_SYMBOL || "TOKEN";
const targetTokenDecimals = Number(process.env.TARGET_TOKEN_DECIMALS) || 8;
const targetTokenCoingeckoId = process.env.TARGET_TOKEN_COINGECKO_ID || "bitcoin";
const usdAmount = Number(process.env.USD_AMOUNT_BUY) || 5;
const runSchedule = process.env.SCHEDULE || "0 0,12 * * *";

const bot = await Bot.createAsync();
console.log("\x1b[33m===== Bot Wallet =====\x1b[0m");
console.log(bot.publicKey.toString());
console.log("Fund this wallet with SOL (for fees) and USDC (to swap)");
console.log("");

console.log('ENVIRONMENT VARIABLES:');
console.log('DEST_WALLET:', process.env.DEST_WALLET);
console.log('TARGET_TOKEN_ADDRESS:', process.env.TARGET_TOKEN_ADDRESS);
console.log('USDC_ADDRESS:', process.env.USDC_ADDRESS);
console.log('TARGET_TOKEN_SYMBOL:', process.env.TARGET_TOKEN_SYMBOL);
console.log('TARGET_TOKEN_DECIMALS:', process.env.TARGET_TOKEN_DECIMALS);
console.log('TARGET_TOKEN_COINGECKO_ID:', process.env.TARGET_TOKEN_COINGECKO_ID);
console.log('USD_AMOUNT_BUY:', process.env.USD_AMOUNT_BUY);
console.log('SCHEDULE:', process.env.SCHEDULE);
console.log('LOCAL_TEST:', process.env.LOCAL_TEST);
console.log('--------------------------------');

const databaseProvider = await DatabaseProvider.create();
const run = createBotRun({
  bot,
  prices: new CoinGeckoProvider(),
  repository: databaseProvider,
  calculator: new Calculator(databaseProvider),
  notify: new Notify(new TelegramProvider()),
  destinationWallet,
  buyingTokenAddress,
  sellingTokenAddress,
  usdAmount,
  tokenSymbol: targetTokenSymbol,
  tokenDecimals: targetTokenDecimals,
  tokenCoingeckoId: targetTokenCoingeckoId,
});

const localTest = process.env.LOCAL_TEST === "true";

if (localTest) {
  console.log("🧪 LOCAL_TEST mode enabled - running immediately");
  await run();
} else {
  schedule.scheduleJob(runSchedule, () => {
    console.log(
      `🤖 Running ${targetTokenSymbol} buy and transfer at`,
      new Date()
    );
    run().catch((err) => console.error("Scheduled run failed:", err));
  });

  uptimeLogger(() => {
    console.log(`🤖 Bot (USDC -> ${targetTokenSymbol}) started at`, new Date());
  });
}

async function shutdown(): Promise<void> {
  console.log("\n🛑 Shutting down gracefully...");
  await databaseProvider.disconnect();
  console.log("✅ Database disconnected");
  process.exit(0);
}

process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
