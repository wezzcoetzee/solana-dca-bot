import {
  findAssociatedTokenPda,
  getTokenDecoder,
  getTokenSize,
  TOKEN_PROGRAM_ADDRESS,
} from "@solana-program/token";
import {
  Keypair,
  LAMPORTS_PER_SOL,
  PublicKey,
  type Connection,
} from "@solana/web3.js";
import bip39 from "bip39";
import { derivePath } from "ed25519-hd-key";
import { lamportsToToken } from "./token-utils";

export async function createBotWallet(): Promise<Keypair> {
  const mnemonic = process.env.MNEMONIC;
  if (!mnemonic) {
    throw new Error("MNEMONIC not set in .env file");
  }

  if (!bip39.validateMnemonic(mnemonic)) {
    throw new Error("Invalid mnemonic phrase");
  }

  const seed = bip39.mnemonicToSeedSync(mnemonic).toString("hex");
  const derivationPath = "m/44'/501'/0'/0'";
  const derivedSeed = derivePath(derivationPath, seed).key;

  return Keypair.fromSeed(derivedSeed);
}

export async function getSolanaBalanceAsync(
  connection: Connection,
  wallet: Keypair
): Promise<number> {
  const solBalanceLamports = await connection.getBalance(wallet.publicKey);
  return Number(solBalanceLamports) / LAMPORTS_PER_SOL;
}

export async function getTokenBalanceAsync(
  connection: Connection,
  wallet: PublicKey,
  tokenAddress: PublicKey,
  decimals: number
): Promise<number> {
  if (!PublicKey.isOnCurve(wallet.toBytes())) {
    throw new Error(`Token account owner ${wallet.toBase58()} is off curve`);
  }

  const [ata] = await findAssociatedTokenPda({
    mint: tokenAddress,
    owner: wallet,
    tokenProgram: TOKEN_PROGRAM_ADDRESS,
  });
  const ataPubkey = new PublicKey(ata);

  const accountInfo = await connection.getAccountInfo(ataPubkey);
  if (!accountInfo) {
    throw new Error(`Token account ${ata} not found`);
  }
  if (accountInfo.owner.toBase58() !== TOKEN_PROGRAM_ADDRESS) {
    throw new Error(`Account ${ata} is not owned by the SPL Token program`);
  }
  if (accountInfo.data.length !== getTokenSize()) {
    throw new Error(`Account ${ata} has an invalid token account size`);
  }

  const tokenAccount = getTokenDecoder().decode(accountInfo.data);
  return lamportsToToken(tokenAccount.amount, decimals);
}
