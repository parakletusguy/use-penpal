export const deletionReceiptKey = "penpal:account-deletion-receipt";
export const deletionReceiptPattern = /^[a-f0-9]{64}$/;
export const deletionReceiptUrl = (receipt: string) => "/privacy/deletion#" + receipt;

export type AccountDeletionReceipt = {
  requestedAt: string;
  completedAt: string | null;
  state: "requested" | "processing" | "interrupted" | "completed";
};
