import { requestUrl } from 'obsidian';
import { checkBitcoinReceipt, verifyPreviousBlock, type PreviousBlockProof } from './bitcoin-proof';

const readText = async (url: string) => (await requestUrl(url)).text;

export const checkReceipt = (receipt: ArrayBuffer, digest: string) => checkBitcoinReceipt(receipt, digest, readText);
export const checkPreviousBlock = (proof: PreviousBlockProof, currentHeight?: number) => verifyPreviousBlock(proof, readText, currentHeight);
