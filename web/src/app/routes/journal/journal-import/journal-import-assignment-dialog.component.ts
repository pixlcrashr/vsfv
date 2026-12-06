import {
  Component,
  ChangeDetectionStrategy,
  computed,
  inject,
  signal,
} from '@angular/core';
import { DIALOG_DATA, DialogRef } from '@angular/cdk/dialog';
import { FormsModule } from '@angular/forms';
import {
  AccountSelectComponent,
  ButtonComponent,
  NotificationService,
} from '../../../shared/components';
import { naturalCompare, formatDateShort } from '../../../shared/utils';
import { CurrencyInputComponent } from './currency-input/currency-input.component';
import {
  AccountOption,
  ImportTransaction,
  JournalImportDataService,
  JournalImportReservation,
} from './journal-import.data-service';

export interface JournalImportAssignmentDialogInput {
  organizationId: string;
  transaction: ImportTransaction;
  accounts: AccountOption[];
  reservations: JournalImportReservation[];
}

export interface JournalImportAssignmentDialogOutput {
  imported: boolean;
}

interface AssignmentRow {
  accountId: string;
  value: string;
  reservationId?: string;
}

/**
 * Dialog for importing one previewed journal transaction: shows all details
 * of the transaction and lets the user assign it to budget accounts before
 * confirming the import (or canceling).
 */
@Component({
  selector: 'app-journal-import-assignment-dialog',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [FormsModule, ButtonComponent, CurrencyInputComponent, AccountSelectComponent],
  template: `
    <div class="bg-white rounded-lg shadow-xl p-4">
      <h2 i18n class="text-sm font-semibold text-gray-900 mb-4">
        Buchung importieren
      </h2>

      <!-- Transaction details -->
      <div class="grid grid-cols-2 gap-x-4 gap-y-2 text-xs">
        <div>
          <span class="block text-[10px] font-medium uppercase tracking-wide text-gray-500 mb-0.5">
            <ng-container i18n>Belegdatum</ng-container>
          </span>
          <span class="text-gray-900">{{ formatDateShort(data.transaction.receiptFrom) }}</span>
        </div>
        <div>
          <span class="block text-[10px] font-medium uppercase tracking-wide text-gray-500 mb-0.5">
            <ng-container i18n>Buchungsdatum</ng-container>
          </span>
          <span class="text-gray-900">{{ formatDateShort(data.transaction.bookedAt) }}</span>
        </div>
        <div>
          <span class="block text-[10px] font-medium uppercase tracking-wide text-gray-500 mb-0.5">
            <ng-container i18n>Betrag</ng-container>
          </span>
          <span class="text-gray-900">{{ formatCurrency(data.transaction.amount) }}</span>
        </div>
        <div>
          <span class="block text-[10px] font-medium uppercase tracking-wide text-gray-500 mb-0.5">
            <ng-container i18n>Referenz</ng-container>
          </span>
          <span class="text-gray-900 break-words">{{ data.transaction.reference }}</span>
        </div>
        <div>
          <span class="block text-[10px] font-medium uppercase tracking-wide text-gray-500 mb-0.5">
            <ng-container i18n>Sollkonto</ng-container>
          </span>
          <span class="text-gray-900">
            {{ data.transaction.debitAccount }}
            @if (data.transaction.debitAccountName) {
              <span class="text-gray-400">({{ data.transaction.debitAccountName }})</span>
            }
          </span>
        </div>
        <div>
          <span class="block text-[10px] font-medium uppercase tracking-wide text-gray-500 mb-0.5">
            <ng-container i18n>Habenkonto</ng-container>
          </span>
          <span class="text-gray-900">
            {{ data.transaction.creditAccount }}
            @if (data.transaction.creditAccountName) {
              <span class="text-gray-400">({{ data.transaction.creditAccountName }})</span>
            }
          </span>
        </div>
        <div class="col-span-2">
          <span class="block text-[10px] font-medium uppercase tracking-wide text-gray-500 mb-0.5">
            <ng-container i18n>Buchungstext</ng-container>
          </span>
          <span class="text-gray-900 break-words">{{ data.transaction.description }}</span>
        </div>
      </div>

      <!-- Budget account assignments -->
      <h3 i18n class="text-xs font-semibold text-gray-900 mt-4 mb-2">
        Haushaltskonto-Zuweisungen
      </h3>
      <div class="space-y-1">
        @for (assignment of assignments(); track $index; let i = $index) {
          <div class="flex gap-1 items-center">
            <app-account-select
              class="flex-1 min-w-0"
              [options]="activeAccounts()"
              [invalid]="!assignment.accountId"
              placeholder="Konto wählen..."
              i18n-placeholder
              [value]="assignment.accountId"
              (valueChange)="onAssignmentAccountChange(i, $event)"
            />
            <app-currency-input
              [value]="assignment.value"
              (valueChange)="onAssignmentValueChange(i, $event)"
            />
            <select
              [ngModel]="assignment.reservationId ?? ''"
              (ngModelChange)="onAssignmentReservationChange(i, $event)"
              class="w-[140px] px-1.5 py-1 text-xs border border-gray-300 rounded bg-white text-gray-900 focus:outline-none focus:ring-1 focus:ring-blue-500"
              i18n-title
              title="Optionale Reservierung, die diesen Betrag abdeckt"
            >
              <option i18n value="">Keine Reservierung</option>
              @for (reservation of reservationsForAccount(assignment.accountId); track reservation.uid) {
                <option [value]="reservation.uid">
                  {{ reservation.revisionLabel }} · {{ reservation.displayName }}
                </option>
              }
            </select>
            <button
              type="button"
              (click)="removeAssignment(i)"
              class="px-1.5 py-1 text-xs text-red-600 border border-red-200 rounded hover:bg-red-50 disabled:opacity-30 disabled:cursor-not-allowed"
            >✕</button>
          </div>
        }
        <button
          type="button"
          (click)="addAssignment()"
          class="w-full px-1.5 py-1 text-xs text-green-700 border border-green-200 rounded hover:bg-green-50"
          i18n
        >+ Zuweisung hinzufügen</button>

        <!-- Assignment summary -->
        <div class="text-right text-[10px] text-gray-400 pt-1 border-t border-gray-100">
          <span>{{ assignedTotal() }}</span>
          <span> - {{ data.transaction.amount }}</span>
          <span
            [class.text-green-600]="!isOverAssigned() && !hasNegativeValues() && assignmentDiff() === '0.00'"
            [class.text-red-500]="isOverAssigned() || hasNegativeValues()"
          > = {{ assignmentDiff() }}</span>
        </div>
      </div>

      <div class="flex justify-end gap-2 mt-4">
        <app-button variant="secondary" (clicked)="cancel()">
          <ng-container i18n>Abbrechen</ng-container>
        </app-button>
        <app-button
          [disabled]="!isValid()"
          [loading]="importing()"
          (clicked)="import()"
        >
          <ng-container i18n>Importieren</ng-container>
        </app-button>
      </div>
    </div>
  `,
})
export class JournalImportAssignmentDialogComponent {
  private readonly dialogRef = inject(DialogRef<JournalImportAssignmentDialogOutput>);
  private readonly dataService = inject(JournalImportDataService);
  private readonly notifications = inject(NotificationService);

  readonly data = inject<JournalImportAssignmentDialogInput>(DIALOG_DATA);

  readonly assignments = signal<AssignmentRow[]>([
    { accountId: '', value: this.data.transaction.amount },
  ]);

  readonly importing = signal(false);

  readonly activeAccounts = computed(() =>
    this.data.accounts
      // Group (container) accounts are removed outright — they cannot be assigned.
      .filter(a => !a.isArchived && !a.isContainer)
      .sort((a, b) => naturalCompare(a.name, b.name))
      .map(a => ({ id: a.id, name: a.name })),
  );

  readonly activeReservations = computed(() =>
    this.data.reservations.filter(r => !r.isDecayed)
  );

  readonly assignedTotal = computed(() =>
    this.assignments()
      // Rows without a chosen account are not counted (they are not sent either).
      .filter(a => a.accountId)
      .reduce((sum, a) => sum + this.parseAmount(a.value), 0)
      .toFixed(2)
  );

  readonly assignmentDiff = computed(() =>
    (this.parseAmount(this.assignedTotal()) - this.parseAmount(this.data.transaction.amount)).toFixed(2)
  );

  /** Over-assigning is invalid; partial (or no) assignment is allowed. */
  readonly isOverAssigned = computed(() =>
    this.parseAmount(this.assignedTotal()) - this.parseAmount(this.data.transaction.amount) > 0.005
  );

  readonly hasNegativeValues = computed(() =>
    this.assignments().some(a => this.parseAmount(a.value) < -0.000001)
  );

  readonly isValid = computed(() => !this.isOverAssigned() && !this.hasNegativeValues());

  /** Template-facing formatters (the template cannot call imports directly). */
  protected readonly formatDateShort = formatDateShort;

  /** Active reservations of one account, labeled with revision + name. */
  reservationsForAccount(accountId: string): JournalImportReservation[] {
    return this.activeReservations().filter(r => r.accountId === accountId);
  }

  onAssignmentAccountChange(index: number, value: string): void {
    // Resetting the reservation makes sense: it was scoped to the previous account.
    this.assignments.update(rows =>
      rows.map((a, i) => (i === index ? { ...a, accountId: value, reservationId: undefined } : a)),
    );
  }

  onAssignmentReservationChange(index: number, value: string): void {
    this.assignments.update(rows =>
      rows.map((a, i) => (i === index ? { ...a, reservationId: value || undefined } : a)),
    );
  }

  onAssignmentValueChange(index: number, value: string): void {
    this.assignments.update(rows =>
      rows.map((a, i) => (i === index ? { ...a, value } : a)),
    );
  }

  addAssignment(): void {
    const remaining = Math.max(
      0,
      this.parseAmount(this.data.transaction.amount) - this.parseAmount(this.assignedTotal()),
    );
    this.assignments.update(rows => [...rows, { accountId: '', value: remaining.toFixed(2) }]);
  }

  removeAssignment(index: number): void {
    this.assignments.update(rows => rows.filter((_, i) => i !== index));
  }

  cancel(): void {
    this.dialogRef.close();
  }

  import(): void {
    if (!this.isValid() || this.importing()) return;
    this.importing.set(true);
    const t = this.data.transaction;

    this.dataService.importTransaction(this.data.organizationId, {
      receiptFrom: t.receiptFrom,
      bookedAt: t.bookedAt,
      amount: t.amount,
      description: t.description,
      reference: t.reference,
      debitAccount: t.debitAccount,
      creditAccount: t.creditAccount,
      // Rows without a chosen account are ignored: the transaction is
      // imported with (partial) assignments or none at all.
      accountAssignments: this.assignments()
        .filter(a => a.accountId)
        .map(a => ({ accountId: a.accountId, value: a.value, reservationId: a.reservationId })),
    }).subscribe({
      next: (result) => {
        this.importing.set(false);
        if (result.success) {
          this.dialogRef.close({ imported: true });
        } else {
          this.notifications.error($localize`Fehler beim Importieren der Buchung`);
        }
      },
      error: (err) => {
        this.importing.set(false);
        this.notifications.error(this.serverErrorMessage(err, $localize`Fehler beim Importieren der Buchung`));
      },
    });
  }

  /** Extracts the server's legacy `{"error": "..."}` message when present. */
  private serverErrorMessage(err: unknown, fallback: string): string {
    const detail = (err as { error?: { error?: string } } | null | undefined)?.error?.error;
    return typeof detail === 'string' && detail ? `${fallback}: ${detail}` : fallback;
  }

  formatCurrency(value: string): string {
    return new Intl.NumberFormat('de-DE', { style: 'currency', currency: 'EUR' }).format(this.parseAmount(value));
  }

  private parseAmount(value: string): number {
    const normalized = value.replace(',', '.');
    const parsed = parseFloat(normalized);
    return isNaN(parsed) ? 0 : parsed;
  }
}
