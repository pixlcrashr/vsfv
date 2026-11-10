export interface Transaction {
  id: string;
  documentDate: Date;
  bookedAt: Date;
  updatedAt: Date;
  amount: string;
  debitLedgerAccountId: string;
  debitAccountCode: string;
  debitAccountName: string;
  creditLedgerAccountId: string;
  creditAccountCode: string;
  creditAccountName: string;
  description: string;
  assignedAccountId: string | null;
  isLedgerClosed: boolean;
  accountAssignments: TransactionAssignment[];
  /** UID of the reservation this transaction belongs to, if any. */
  reservationId: string | null;
}

export interface TransactionAssignment {
  id: string;
  accountId: string;
  accountCode: string;
  accountName: string;
  value: string;
  /** UID of the reservation covering this assignment, if any. */
  reservationId: string | null;
}
