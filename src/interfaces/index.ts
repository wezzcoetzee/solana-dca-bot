export interface Transaction {
  id?: string;
  date: Date;
  wallet: string;
  amount: number;
  tokenPrice: number;
  symbol: string;
}

export interface ITransactionRepository {
  /** Saving the same signature twice keeps one row, so a failed save can be retried. */
  insertTransactionAsync(
    signature: string,
    wallet: string,
    amount: number,
    tokenPrice: number,
    symbol: string
  ): Promise<void>;
  getTransactionsAsync(wallet: string): Promise<Transaction[]>;
}

export interface IPriceProvider {
  getPriceAsync(token: string): Promise<number>;
}

export interface INotificationProvider {
  sendMessage(message: string): Promise<void>;
}

export interface CalculatorResponse {
  totalSpent: number;
  currentValue: number;
  profit: number;
  roi: number;
  averageBuyPrice: number;
}

export interface WalletBalances {
  gasTokenBalance: number;
  sellTokenBalance: number;
  buyTokenBalance: number;
}

export interface TransactionDetails {
  amountPurchased: number;
  tokenPrice: number;
  transactionSignature: string;
  usdAmountPurchased: number;
  tokenSymbol: string;
}

export interface Notification {
  transaction: TransactionDetails;
  balances: WalletBalances;
  stats: CalculatorResponse;
}

export interface SwapResult {
  outAmount: string;
  signature: string;
}

export interface ISwapProvider {
  /**
   * Rejects only when nothing was bought and nothing that was sent can still
   * land, so the caller may try again. Calls `onUnresolved` if that stays unknown for long.
   */
  executeSwapAsync(
    inputMint: string,
    outputMint: string,
    amount: number,
    destinationWallet: string,
    slippageBps: number,
    onUnresolved: (signature: string) => void
  ): Promise<SwapResult>;
}
