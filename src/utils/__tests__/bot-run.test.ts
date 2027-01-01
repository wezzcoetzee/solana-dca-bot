import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { PublicKey } from "@solana/web3.js";
import { FakeChain, TEST_MNEMONIC, testWallet } from "../../../tests/fake-chain";
import {
  MockNotificationProvider,
  MockPriceProvider,
  MockTransactionRepository,
} from "../../../tests/mocks";
import JupiterSwapProvider from "../../providers/jupiter";
import { createBotRun } from "../bot-run";
import Calculator from "../calculator";
import Notify from "../notify";
import SolanaBot from "../solana-bot";

const WALLET = "9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM";
const BALANCES = {
  amountPurchased: 0.0001,
  gasTokenBalance: 1,
  sellTokenBalance: 500,
  buyTokenBalance: 0.01,
};

describe("a scheduled run", () => {
  const originalMnemonic = process.env.MNEMONIC;
  const originalRpc = process.env.RPC_ENDPOINT;
  let chain: FakeChain;
  let prices: MockPriceProvider;
  let repository: MockTransactionRepository;
  let telegram: MockNotificationProvider;
  let provider: JupiterSwapProvider;
  let bot: SolanaBot;
  let run: () => Promise<void>;

  beforeEach(async () => {
    process.env.MNEMONIC = TEST_MNEMONIC;
    process.env.RPC_ENDPOINT = "http://127.0.0.1:1";
    chain = new FakeChain();
    prices = new MockPriceProvider();
    repository = new MockTransactionRepository();
    telegram = new MockNotificationProvider();
    provider = new JupiterSwapProvider(chain.connection, await testWallet(), "test-key", {
      pollMs: 5,
      unresolvedAlertMs: 400,
    });
    Object.assign(provider, { jupiterApi: chain.jupiterApi });
    bot = await SolanaBot.createAsync(provider);
    spyOn(bot, "getWalletBalancesAsync").mockResolvedValue(BALANCES);
    run = createBotRun({
      bot,
      prices,
      repository,
      calculator: new Calculator(repository),
      notify: new Notify(telegram),
      destinationWallet: new PublicKey(WALLET),
      buyingTokenAddress: new PublicKey("3NZ9JMVBmGAqocybic2c8LQCKQaFPnRZbF3HSKc7Wbx8"),
      sellingTokenAddress: new PublicKey("EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v"),
      usdAmount: 5,
      tokenSymbol: "cbBTC",
      tokenDecimals: 8,
      tokenCoingeckoId: "bitcoin",
      retryDelayMs: 1,
    });
  });

  afterEach(async () => {
    await chain.stop();
    if (originalMnemonic === undefined) delete process.env.MNEMONIC;
    else process.env.MNEMONIC = originalMnemonic;
    if (originalRpc === undefined) delete process.env.RPC_ENDPOINT;
    else process.env.RPC_ENDPOINT = originalRpc;
  });

  async function expectOneRecordedPurchase(tokenPrice = 50000): Promise<void> {
    expect(chain.purchases).toHaveLength(1);
    expect(await repository.getTransactionsAsync(WALLET)).toMatchObject([
      { id: chain.purchases[0], amount: 5, tokenPrice, symbol: "cbBTC" },
    ]);
  }

  describe("after the swap", () => {
    test("retries a failed price on its own", async () => {
      spyOn(prices, "getPriceAsync").mockRejectedValueOnce(new Error("CoinGecko 429"));

      await run();

      await expectOneRecordedPurchase();
      expect(telegram.messages).toHaveLength(1);
    });

    test("records the price paid when no price can be fetched", async () => {
      spyOn(prices, "getPriceAsync").mockRejectedValue(new Error("CoinGecko down"));

      await run();

      // $5 for 10000 units of an 8-decimal token
      await expectOneRecordedPurchase(50000);
      expect(telegram.messages).toHaveLength(1);
    });

    test("retries a failed database write on its own", async () => {
      spyOn(repository, "insertTransactionAsync").mockRejectedValueOnce(new Error("DB restarting"));

      await run();

      await expectOneRecordedPurchase();
      expect(telegram.messages).toHaveLength(1);
    });

    test("logs and sends the details when the record cannot be saved", async () => {
      spyOn(repository, "insertTransactionAsync").mockRejectedValue(new Error("DB down"));
      const errors = spyOn(console, "error");

      await run();

      expect(chain.purchases).toHaveLength(1);
      const logged = errors.mock.calls.flat().join("\n");
      errors.mockRestore();
      for (const text of [logged, telegram.messages.join("\n")]) {
        expect(text).toContain(chain.purchases[0]);
        expect(text).toContain("$5");
        expect(text).toContain("0.0001 cbBTC");
        expect(text).toContain("$50000");
      }
    });

    test("keeps the record and still reports the purchase when balances fail", async () => {
      spyOn(bot, "getWalletBalancesAsync").mockRejectedValue(new Error("RPC down"));

      await run();

      await expectOneRecordedPurchase();
      expect(telegram.messages).toHaveLength(1);
      expect(telegram.messages[0]).toContain(chain.purchases[0]);
    });

    test("keeps the record when Telegram fails", async () => {
      spyOn(telegram, "sendMessage").mockRejectedValue(new Error("Telegram down"));

      await run();

      await expectOneRecordedPurchase();
    });
  });

  describe("sending the swap", () => {
    test("retries a failure before sending", async () => {
      spyOn(chain.jupiterApi, "quoteGet").mockRejectedValueOnce(new Error("Jupiter 503"));

      await run();

      expect(chain.sends).toHaveLength(1);
      await expectOneRecordedPurchase();
    });

    test("retries after a preflight failure", async () => {
      chain.outcomes = [{ response: "preflight failure" }];

      await run();

      expect(chain.sends).toHaveLength(2);
      await expectOneRecordedPurchase();
    });

    test.each(["connection lost", "preflight failure"] as const)(
      "does not buy again when sending reports a %s but the swap lands",
      async (response) => {
        chain.outcomes = [{ response, landsAfterMs: 100 }];

        await run();
        await chain.settle();

        expect(chain.sends).toHaveLength(1);
        await expectOneRecordedPurchase();
      }
    );

    test("does not buy again when a swap lands after a confirmation timeout", async () => {
      chain.outcomes = [{ landsAfterMs: 200 }];

      await run();
      await chain.settle();

      expect(chain.sends).toHaveLength(1);
      await expectOneRecordedPurchase();
    });

    test("buys again only once a swap that never landed has expired", async () => {
      chain.outcomes = [{}];
      let heightAtSecondSend = 0;
      const buildSwap = chain.jupiterApi.swapPost;
      const lastValid: number[] = [];
      chain.jupiterApi.swapPost = async () => {
        heightAtSecondSend = chain.height;
        const swap = await buildSwap();
        lastValid.push(swap.lastValidBlockHeight);
        return swap;
      };

      await run();

      expect(chain.sends).toHaveLength(2);
      expect(heightAtSecondSend).toBeGreaterThan(lastValid[0]);
      await expectOneRecordedPurchase();
    });

    test("does not take a lagging node's silence as proof of expiry", async () => {
      chain.outcomes = [{ landsAfterMs: 200 }];
      chain.statusLagBlocks = 180;

      await run();
      await chain.settle();

      expect(chain.sends).toHaveLength(1);
      await expectOneRecordedPurchase();
    });

    test("does not trust an expiry height that Jupiter puts in the past", async () => {
      chain.outcomes = [{ landsAfterMs: 100 }];
      const buildSwap = chain.jupiterApi.swapPost;
      chain.jupiterApi.swapPost = async () => ({ ...(await buildSwap()), lastValidBlockHeight: 0 });

      await run();
      await chain.settle();

      expect(chain.sends).toHaveLength(1);
      await expectOneRecordedPurchase();
    });

    test("buys again after an on-chain failure", async () => {
      chain.outcomes = [{ landsAfterMs: 0, failsOnChain: true }];

      await run();

      expect(chain.sends).toHaveLength(2);
      await expectOneRecordedPurchase();
    });

    test("alerts once and never buys while the outcome is unknown", async () => {
      chain.outcomes = [{ landsAfterMs: 0 }];
      chain.statusesDown = true;

      const first = run();
      await Bun.sleep(700);
      await run();

      expect(chain.sends).toHaveLength(1);
      expect(telegram.messages).toHaveLength(1);
      expect(telegram.messages[0]).toContain(chain.sends[0]);

      chain.statusesDown = false;
      await first;
      expect(chain.sends).toHaveLength(1);
      await expectOneRecordedPurchase();
    });
  });

  test("is skipped while the previous one is still going", async () => {
    chain.outcomes = [{ landsAfterMs: 100 }];

    await Promise.all([run(), run()]);

    expect(chain.sends).toHaveLength(1);
    await expectOneRecordedPurchase();

    await run();
    expect(chain.purchases).toHaveLength(2);
  });
});
