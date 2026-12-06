import {
  Component,
  ChangeDetectionStrategy,
  computed,
  inject,
  signal,
} from '@angular/core';
import { DIALOG_DATA, DialogRef } from '@angular/cdk/dialog';
import { merge } from 'rxjs';
import { filter } from 'rxjs/operators';
import { FormsModule } from '@angular/forms';
import { Observable, forkJoin } from 'rxjs';
import {
  ButtonComponent,
  LoadingSpinnerComponent,
  StatusBadgeComponent,
  NotificationService,
} from '../../../shared/components';
import { formatDateShort, formatCurrency, naturalCompare } from '../../../shared/utils';
import { Transaction, Account } from '../../../shared/models';
import { TransactionEditDataService, TransactionReservationOption } from './transaction-edit.data-service';

export interface TransactionDetailDialogInput {
  organizationId: string;
  transactionId: string;
}

export interface TransactionDetailDialogOutput {
  /** Whether assignments or the reservation were saved while the dialog was open. */
  saved: boolean;
}

/**
 * Dialog for viewing one transaction and editing its budget-account
 * assignments and reservation (replaces the former transaction edit route).
 * Closes with {@link TransactionDetailDialogOutput}, so the opener can reload
 * what the changes affected.
 */
@Component({
  selector: 'app-transaction-detail-dialog',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [FormsModule, ButtonComponent, LoadingSpinnerComponent, StatusBadgeComponent],
  template: `
    <div class="bg-white rounded-lg shadow-xl p-4">
      @if (loading()) {
        <app-loading-spinner i18n-text text="Transaktion wird geladen..." />
      } @else if (transaction()) {
        <h2 i18n class="text-sm font-semibold text-gray-900 mb-4">
          Transaktionsdetails
        </h2>

        <!-- Transaction details -->
        <div class="grid grid-cols-2 gap-x-4 gap-y-2 text-xs">
          <div>
            <span class="block text-[10px] font-medium uppercase tracking-wide text-gray-500 mb-0.5">
              <ng-container i18n>Belegdatum</ng-container>
            </span>
            <span class="text-gray-900">{{ formatDate(transaction()!.documentDate) }}</span>
          </div>
          <div>
            <span class="block text-[10px] font-medium uppercase tracking-wide text-gray-500 mb-0.5">
              <ng-container i18n>Gebucht am</ng-container>
            </span>
            <span class="text-gray-900">{{ formatDate(transaction()!.bookedAt) }}</span>
          </div>
          <div>
            <span class="block text-[10px] font-medium uppercase tracking-wide text-gray-500 mb-0.5">
              <ng-container i18n>Betrag</ng-container>
            </span>
            <span class="text-sm font-semibold text-gray-900">
              {{ formatAmount(transaction()!.amount) }}
            </span>
          </div>
          <div>
            <span class="block text-[10px] font-medium uppercase tracking-wide text-gray-500 mb-0.5">
              <ng-container i18n>Zuordnungsstatus</ng-container>
            </span>
            <app-status-badge size="sm" [variant]="isFullyAssigned() ? 'success' : 'warning'">
              <ng-container i18n>{{ isFullyAssigned() ? 'Vollständig zugeordnet' : 'Teilweise zugeordnet' }}</ng-container>
            </app-status-badge>
          </div>
          <div>
            <span class="block text-[10px] font-medium uppercase tracking-wide text-gray-500 mb-0.5">
              <ng-container i18n>Soll-Konto</ng-container>
            </span>
            <span class="text-gray-900">
              {{ transaction()!.debitAccountCode }} {{ transaction()!.debitAccountName }}
            </span>
          </div>
          <div>
            <span class="block text-[10px] font-medium uppercase tracking-wide text-gray-500 mb-0.5">
              <ng-container i18n>Haben-Konto</ng-container>
            </span>
            <span class="text-gray-900">
              {{ transaction()!.creditAccountCode }} {{ transaction()!.creditAccountName }}
            </span>
          </div>
          <div>
            <span class="block text-[10px] font-medium uppercase tracking-wide text-gray-500 mb-0.5">
              <ng-container i18n>Reservierung</ng-container>
            </span>
            <select
              [ngModel]="selectedReservationId"
              (ngModelChange)="onReservationChange($event)"
              [disabled]="!!transaction()?.isLedgerClosed"
              class="w-full px-1.5 py-1 text-xs border border-gray-300 rounded bg-white text-gray-900 focus:outline-none focus:ring-1 focus:ring-blue-500"
              i18n-title
              title="Optional: ordnet die Buchung einer Reservierung zur Nachverfolgung zu."
            >
              <option i18n value="">Keine Reservierung</option>
              @for (reservation of reservations(); track reservation.uid) {
                <option [value]="reservation.uid">{{ reservation.label }}</option>
              }
            </select>
          </div>
          <div class="col-span-2">
            <span class="block text-[10px] font-medium uppercase tracking-wide text-gray-500 mb-0.5">
              <ng-container i18n>Buchungstext</ng-container>
            </span>
            <span class="text-gray-900 break-words whitespace-pre-line">
              {{ transaction()!.description || '-' }}
            </span>
          </div>
        </div>

        <!-- Budget account assignments -->
        <h3 i18n class="text-xs font-semibold text-gray-900 mt-4 mb-2">
          Kontenzuordnungen
        </h3>

        <!-- Progress bar -->
        <div class="mb-2">
          <div class="h-1.5 bg-gray-100 rounded-full overflow-hidden">
            <div
              class="h-full transition-all duration-300"
              [class]="assignmentPercentage() === 100 ? 'bg-green-500' : assignmentPercentage() > 100 ? 'bg-red-500' : 'bg-amber-500'"
              [style.width.%]="Math.min(assignmentPercentage(), 100)"
            ></div>
          </div>
          <div class="flex justify-between text-[10px] text-gray-400 mt-1">
            <span i18n>{{ assignmentPercentage().toFixed(1) }}% zugeordnet</span>
            <span [class.text-red-500]="assignmentPercentage() > 100">
              {{ formatAmount(assignedTotal()) }} / {{ formatAmount(transaction()!.amount) }}
            </span>
          </div>
        </div>

        <!-- Closed ledger notice -->
        @if (transaction()?.isLedgerClosed) {
          <p i18n class="text-xs text-red-500 text-center py-2 mb-2">
            Geschäftsjahr ist geschlossen — Zuordnungen können nicht bearbeitet werden.
          </p>
        }

        <!-- Assignments -->
        <div class="space-y-1">
          @for (assignment of editableAssignments(); track $index; let i = $index) {
            <div class="flex gap-1 items-center">
              <select
                [ngModel]="assignment.accountId"
                (ngModelChange)="onAssignmentAccountChange(i, $event)"
                class="flex-1 min-w-0 px-1.5 py-1 text-xs border border-gray-300 rounded bg-white text-gray-900 focus:outline-none focus:ring-1 focus:ring-blue-500"
                [class.border-red-300]="!assignment.accountId"
                [disabled]="transaction()?.isLedgerClosed || assignmentSaving()"
              >
                <option value="" i18n>Konto wählen...</option>
                @for (account of selectableAccounts(); track account.id) {
                  <option [value]="account.id" [disabled]="account.id !== assignment.accountId && usedAccountIds().has(account.id)">
                    {{ account.displayFullCode }} - {{ account.displayFullName }}
                  </option>
                }
              </select>
              <input
                type="text"
                inputmode="decimal"
                [ngModel]="assignment.value"
                (ngModelChange)="onAssignmentValueChange(i, $event)"
                class="w-20 px-1.5 py-1 text-xs text-right border border-gray-300 rounded bg-white text-gray-900 focus:outline-none focus:ring-1 focus:ring-blue-500"
                [disabled]="transaction()?.isLedgerClosed || assignmentSaving()"
              />
              <button
                type="button"
                (click)="removeAssignment(i)"
                [disabled]="transaction()?.isLedgerClosed || assignmentSaving()"
                class="px-1.5 py-1 text-xs text-red-600 border border-red-200 rounded hover:bg-red-50 disabled:opacity-30 disabled:cursor-not-allowed"
              >✕</button>
            </div>
          }
          @if (editableAssignments().length === 0) {
            <p i18n class="text-xs text-gray-400 text-center py-2">
              Keine Kontenzuordnungen vorhanden.
            </p>
          }
          @if (canAddAssignments()) {
            <button
              type="button"
              (click)="addAssignment()"
              [disabled]="assignmentSaving()"
              class="w-full px-1.5 py-1 text-xs text-green-700 border border-green-200 rounded hover:bg-green-50 disabled:opacity-30 disabled:cursor-not-allowed"
              i18n
            >+ Zuweisung hinzufügen</button>
          }
        </div>

        <!-- Footer -->
        <div class="flex justify-end gap-2 mt-4">
          <app-button variant="secondary" (clicked)="close()">
            <ng-container i18n>Abbrechen</ng-container>
          </app-button>
          <app-button
            [disabled]="!hasUnsavedChanges()"
            [loading]="assignmentSaving()"
            (clicked)="saveAssignments()"
          >
            <ng-container i18n>Zuweisungen speichern</ng-container>
          </app-button>
        </div>
      }
    </div>
  `,
})
export class TransactionDetailDialogComponent {
  private readonly dialogRef = inject(DialogRef<TransactionDetailDialogOutput>);
  private readonly dataService = inject(TransactionEditDataService);
  private readonly notifications = inject(NotificationService);

  readonly data = inject<TransactionDetailDialogInput>(DIALOG_DATA);

  readonly loading = signal(true);
  readonly assignmentSaving = signal(false);
  readonly transaction = signal<Transaction | null>(null);
  readonly availableAccounts = signal<Account[]>([]);
  readonly reservations = signal<TransactionReservationOption[]>([]);

  /** Set once a save went through, so the opener knows to reload. */
  readonly saved = signal(false);

  selectedReservationId = '';
  private originalReservationId = '';

  readonly selectableAccounts = computed(() =>
    this.availableAccounts().filter(a => !a.isContainer).sort((a, b) => naturalCompare(a.code, b.code))
  );
  readonly usedAccountIds = computed(() =>
    new Set(this.editableAssignments().map(a => a.accountId).filter(Boolean))
  );

  private originalAssignments = signal<ReadonlyArray<{id: string; accountId: string; value: string}>>([]);
  readonly editableAssignments = signal<Array<{id: string; accountId: string; value: string}>>([]);

  readonly Math = Math;

  readonly assignedTotal = computed(() => {
    const total = this.editableAssignments().reduce(
      (sum, a) => sum + parseFloat(a.value || '0'),
      0,
    );
    return total.toFixed(2);
  });

  readonly assignmentPercentage = computed(() => {
    const tx = this.transaction();
    if (!tx) return 0;
    const total = parseFloat(tx.amount);
    const assigned = parseFloat(this.assignedTotal());
    return total > 0 ? (assigned / total) * 100 : 0;
  });

  readonly isFullyAssigned = computed(() => {
    return Math.abs(this.assignmentPercentage() - 100) < 0.01;
  });

  readonly canAddAssignments = computed(() => {
    const tx = this.transaction();
    if (!tx) return false;
    return !tx.isLedgerClosed && this.usedAccountIds().size < this.selectableAccounts().length;
  });

  readonly hasUnsavedChanges = computed(() => {
    if (this.selectedReservationId !== this.originalReservationId) return true;
    const current = this.editableAssignments();
    const original = this.originalAssignments();
    if (current.length !== original.length) return true;
    if (current.some(c => c.id === '')) return true;
    for (const orig of original) {
      const curr = current.find(c => c.id === orig.id);
      if (!curr) return true;
      if (curr.accountId !== orig.accountId || curr.value !== orig.value) return true;
    }
    return false;
  });

  constructor() {
    this.loadTransaction();
    this.loadAccounts();
    this.loadReservations();

    // The dialog is opened with disableClose, so backdrop clicks and Escape go
    // through close() and still report whether anything was saved.
    merge(
      this.dialogRef.backdropClick,
      this.dialogRef.keydownEvents.pipe(filter(event => event.key === 'Escape')),
    ).subscribe(() => this.close());
  }

  /** Closes the dialog and reports whether anything was saved meanwhile. */
  close(): void {
    this.dialogRef.close({ saved: this.saved() });
  }

  private loadReservations(): void {
    this.dataService.listReservations(this.data.organizationId).subscribe({
      next: (reservations) => this.reservations.set(reservations),
      error: () => this.reservations.set([]),
    });
  }

  onReservationChange(value: string): void {
    this.selectedReservationId = value;
  }

  private loadAccounts(): void {
    this.dataService.listAvailableAccounts(this.data.organizationId).subscribe({
      next: (accounts) => this.availableAccounts.set(accounts),
    });
  }

  private loadTransaction(): void {
    this.dataService.getTransaction(this.data.organizationId, this.data.transactionId).subscribe({
      next: (transaction) => {
        this.transaction.set(transaction);
        const assignments = transaction.accountAssignments.map(a => ({
          id: a.id,
          accountId: a.accountId,
          value: a.value,
        }));
        this.editableAssignments.set(assignments.map(a => ({ ...a })));
        this.originalAssignments.set(assignments);
        this.selectedReservationId = transaction.reservationId ?? '';
        this.originalReservationId = this.selectedReservationId;
        this.loading.set(false);
      },
      error: () => {
        this.notifications.error($localize`Fehler beim Laden der Buchung`);
        this.loading.set(false);
      },
    });
  }

  onAssignmentAccountChange(index: number, accountId: string): void {
    const assignments = this.editableAssignments();
    assignments[index] = { ...assignments[index], accountId };
    this.editableAssignments.set([...assignments]);
  }

  onAssignmentValueChange(index: number, value: string): void {
    const assignments = this.editableAssignments();
    assignments[index] = { ...assignments[index], value };
    this.editableAssignments.set([...assignments]);
  }

  addAssignment(): void {
    const tx = this.transaction();
    if (!tx) return;
    const remaining = parseFloat(tx.amount) - parseFloat(this.assignedTotal());
    const value = Math.max(0, remaining).toFixed(2);
    this.editableAssignments.update(arr => [
      ...arr,
      { id: '', accountId: '', value },
    ]);
  }

  removeAssignment(index: number): void {
    this.editableAssignments.update(arr => arr.filter((_, i) => i !== index));
  }

  saveAssignments(): void {
    const tx = this.transaction();
    if (!tx) return;

    this.assignmentSaving.set(true);
    const current = this.editableAssignments();
    const original = this.originalAssignments();

    const toDelete: string[] = [];
    for (const orig of original) {
      if (!current.find(c => c.id === orig.id)) {
        toDelete.push(orig.id);
      }
    }

    const toCreate: Array<{accountId: string; value: string}> = [];
    const toUpdate: Array<{id: string; accountId: string; value: string}> = [];
    for (const curr of current) {
      if (!curr.accountId) continue;
      if (!curr.id) {
        toCreate.push({ accountId: curr.accountId, value: curr.value });
      } else {
        const orig = original.find(o => o.id === curr.id);
        if (orig && (orig.accountId !== curr.accountId || orig.value !== curr.value)) {
          toUpdate.push({ id: curr.id, accountId: curr.accountId, value: curr.value });
        }
      }
    }

    const operations: Observable<unknown>[] = [];
    if (this.selectedReservationId !== this.originalReservationId) {
      operations.push(this.dataService.updateReservation(
        this.data.organizationId, tx.id, this.selectedReservationId || null,
      ));
    }
    for (const id of toDelete) {
      operations.push(this.dataService.deleteAssignment(this.data.organizationId, tx.id, id));
    }
    for (const c of toCreate) {
      operations.push(this.dataService.createAssignment(this.data.organizationId, tx.id, c));
    }
    for (const u of toUpdate) {
      operations.push(this.dataService.updateAssignment(this.data.organizationId, tx.id, u.id, u));
    }

    if (operations.length === 0) {
      this.assignmentSaving.set(false);
      return;
    }

    forkJoin(operations).subscribe({
      next: () => {
        this.loadTransaction();
        this.assignmentSaving.set(false);
        this.saved.set(true);
        this.notifications.success($localize`Änderungen erfolgreich gespeichert`);
      },
      error: () => {
        this.notifications.error($localize`Fehler beim Speichern`);
        this.assignmentSaving.set(false);
      },
    });
  }

  formatDate(date: Date): string {
    return formatDateShort(date);
  }

  formatAmount(value: string): string {
    const num = parseFloat(value);
    return formatCurrency(num);
  }
}
