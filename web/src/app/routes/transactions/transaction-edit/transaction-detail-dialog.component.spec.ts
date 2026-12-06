import { TestBed } from '@angular/core/testing';
import { Dialog, DialogRef } from '@angular/cdk/dialog';
import { of } from 'rxjs';
import { firstValueFrom } from 'rxjs';

import {
  TransactionDetailDialogComponent,
  TransactionDetailDialogInput,
  TransactionDetailDialogOutput,
} from './transaction-detail-dialog.component';
import { TransactionEditDataService } from './transaction-edit.data-service';
import { Transaction, Account } from '../../../shared/models';

function transaction(changes: Partial<Transaction> = {}): Transaction {
  return {
    id: 't1',
    documentDate: new Date(2025, 4, 15),
    bookedAt: new Date(2025, 4, 16),
    updatedAt: new Date(2025, 4, 17),
    amount: '100.00',
    debitLedgerAccountId: 'la-1',
    debitAccountCode: '1100',
    debitAccountName: 'Bank',
    creditLedgerAccountId: 'la-2',
    creditAccountCode: '2100',
    creditAccountName: 'Personalkosten',
    description: 'Büromaterial',
    assignedAccountId: null,
    isLedgerClosed: false,
    reservationId: 'res-1',
    accountAssignments: [
      { id: 'as1', accountId: 'acc-1', accountCode: '2.1.1', accountName: 'Gehälter', value: '10.00', reservationId: null },
      { id: 'as2', accountId: 'acc-2', accountCode: '2.1.2', accountName: 'Sozialabgaben', value: '20.00', reservationId: null },
    ],
    ...changes,
  };
}

const accounts: Account[] = [
  {
    id: 'acc-1',
    code: '2.1.1',
    fullCode: '2-1-1',
    displayFullCode: '2-1-1',
    displayFullName: 'Gehälter',
    name: 'Gehälter',
    description: '',
    isArchived: false,
    isContainer: false,
    parentAccountId: null,
  },
  {
    id: 'acc-2',
    code: '2.1.2',
    fullCode: '2-1-2',
    displayFullCode: '2-1-2',
    displayFullName: 'Sozialabgaben',
    name: 'Sozialabgaben',
    description: '',
    isArchived: false,
    isContainer: false,
    parentAccountId: null,
  },
  {
    id: 'acc-3',
    code: '2.2.1',
    fullCode: '2-2-1',
    displayFullCode: '2-2-1',
    displayFullName: 'Büromaterial',
    name: 'Büromaterial',
    description: '',
    isArchived: false,
    isContainer: false,
    parentAccountId: null,
  },
];

type StubDataService = {
  getTransaction: ReturnType<typeof vi.fn>;
  listAvailableAccounts: ReturnType<typeof vi.fn>;
  listReservations: ReturnType<typeof vi.fn>;
  updateReservation: ReturnType<typeof vi.fn>;
  createAssignment: ReturnType<typeof vi.fn>;
  updateAssignment: ReturnType<typeof vi.fn>;
  deleteAssignment: ReturnType<typeof vi.fn>;
};

function stubDataService(): StubDataService {
  return {
    getTransaction: vi.fn(() => of(transaction())),
    listAvailableAccounts: vi.fn(() => of(accounts)),
    listReservations: vi.fn(() =>
      of([
        { uid: 'res-1', label: 'R 2025', isDecayed: false },
        { uid: 'res-2', label: 'R 2026', isDecayed: false },
      ]),
    ),
    updateReservation: vi.fn(() => of(undefined)),
    createAssignment: vi.fn(() => of({})),
    updateAssignment: vi.fn(() => of({})),
    deleteAssignment: vi.fn(() => of(undefined)),
  };
}

/** Opens the dialog the way the journal list does and returns its component. */
function openDialog(
  dataService: StubDataService,
): {
  dialogRef: DialogRef<TransactionDetailDialogOutput, TransactionDetailDialogComponent>;
  component: TransactionDetailDialogComponent;
} {
  const dialogRef = TestBed.inject(Dialog).open<
    TransactionDetailDialogOutput,
    TransactionDetailDialogInput,
    TransactionDetailDialogComponent
  >(
    TransactionDetailDialogComponent,
    {
      disableClose: true,
      data: { organizationId: 'org', transactionId: 't1' },
      providers: [{ provide: TransactionEditDataService, useValue: dataService }],
    },
  );

  return { dialogRef, component: dialogRef.componentInstance! };
}

describe('TransactionDetailDialogComponent', () => {
  let dataService: StubDataService;

  beforeEach(async () => {
    await TestBed.configureTestingModule({}).compileComponents();
    dataService = stubDataService();
  });

  it('loads and prepares the transaction for editing', () => {
    const { component } = openDialog(dataService);

    expect(component.loading()).toBe(false);
    expect(component.transaction()!.id).toBe('t1');
    expect(component.selectedReservationId).toBe('res-1');
    expect(component.editableAssignments().map((a) => a.id)).toEqual(['as1', 'as2']);
    expect(component.hasUnsavedChanges()).toBe(false);
    expect(component.canAddAssignments()).toBe(true);
  });

  it('reports nothing saved when closed without changes', async () => {
    const { dialogRef, component } = openDialog(dataService);
    const closed = firstValueFrom(dialogRef.closed);

    component.close();

    expect(await closed).toEqual({ saved: false });
  });

  it('closes with the saved flag when the backdrop is clicked', async () => {
    const { dialogRef, component } = openDialog(dataService);
    const closed = firstValueFrom(dialogRef.closed);

    component.onReservationChange('res-2');
    component.saveAssignments();
    expect(component.saved()).toBe(true);

    // The dialog is opened with disableClose, so the backdrop click only
    // reaches the dialog's own close(), which reports the saved flag.
    document.querySelector('.cdk-overlay-backdrop')!.dispatchEvent(new MouseEvent('click'));

    expect(await closed).toEqual({ saved: true });
  });

  it('saves exactly the diffed assignment and reservation changes', () => {
    const { component } = openDialog(dataService);

    // Update one assignment, remove the other, add a new one, switch the reservation.
    component.onAssignmentValueChange(0, '15.00');
    component.removeAssignment(1);
    component.addAssignment();
    component.onAssignmentAccountChange(2, 'acc-3');
    component.onAssignmentValueChange(2, '25.00');
    component.onReservationChange('res-2');

    component.saveAssignments();

    expect(dataService.updateReservation).toHaveBeenCalledWith('org', 't1', 'res-2');
    expect(dataService.deleteAssignment).toHaveBeenCalledWith('org', 't1', 'as2');
    expect(dataService.createAssignment).toHaveBeenCalledWith('org', 't1', {
      accountId: 'acc-3',
      value: '25.00',
    });
    expect(dataService.updateAssignment).toHaveBeenCalledWith('org', 't1', 'as1', {
      id: 'as1',
      accountId: 'acc-1',
      value: '15.00',
    });
    // The dialog stays open and reloaded the saved transaction.
    expect(component.hasUnsavedChanges()).toBe(false);
    expect(component.saved()).toBe(true);
    expect(dataService.getTransaction).toHaveBeenCalledTimes(2);
  });

  it('does not save anything without changes', () => {
    const { component } = openDialog(dataService);

    component.saveAssignments();

    expect(dataService.updateReservation).not.toHaveBeenCalled();
    expect(dataService.createAssignment).not.toHaveBeenCalled();
    expect(dataService.updateAssignment).not.toHaveBeenCalled();
    expect(dataService.deleteAssignment).not.toHaveBeenCalled();
    expect(component.assignmentSaving()).toBe(false);
  });
});
