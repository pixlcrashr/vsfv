import {
  Component,
  ChangeDetectionStrategy,
  inject,
  signal,
  computed,
  OnInit,
  Injector,
} from '@angular/core';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute } from '@angular/router';
import { Dialog } from '@angular/cdk/dialog';
import {
  PageContentLayoutComponent,
  BreadcrumbItem,
  ButtonComponent,
  LoadingSpinnerComponent,
  NotificationService,
} from '../../../shared/components';
import { formatDateShort } from '../../../shared/utils';
import {
  JournalImportDataService,
  ImportTransaction,
  AccountOption,
  JournalImportReservation,
  JournalImportType,
} from './journal-import.data-service';
import {
  JournalImportAssignmentDialogComponent,
  JournalImportAssignmentDialogInput,
  JournalImportAssignmentDialogOutput,
} from './journal-import-assignment-dialog.component';

interface TransactionRow {
  transaction: ImportTransaction;
  imported: boolean;
  ignored: boolean;
}

@Component({
  selector: 'app-journal-import',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    FormsModule,
    PageContentLayoutComponent,
    ButtonComponent,
    LoadingSpinnerComponent,
  ],
  template: `
    <app-page-content-layout [breadcrumbs]="breadcrumbs">
      <div layout-content>
        @if (loading()) {
          <app-loading-spinner [fullPage]="true" i18n-text text="Wird geladen..." />
        } @else {
          <div class="mx-auto w-full max-w-7xl space-y-3">
            @if (!transactions()) {
              <!-- Upload Form -->
              <div class="bg-white rounded-lg border border-gray-200 p-4">
                <h2 i18n class="text-sm font-semibold text-gray-900 mb-4">
                  Buchungen importieren
                </h2>

                <div class="space-y-3">
                  <div>
                    <label
                      for="type"
                      class="block text-xs font-medium text-gray-700 mb-1"
                    >
                      <ng-container i18n>Importtyp</ng-container>
                    </label>
                    <select
                      id="type"
                      [(ngModel)]="selectedType"
                      class="w-full px-2 py-1.5 text-sm border border-gray-300 rounded bg-white text-gray-900 focus:outline-none focus:ring-2 focus:ring-blue-500"
                    >
                      <option i18n value="">Bitte wählen...</option>
                      <option i18n value="lexware">Lexware Buchhaltung</option>
                      <option i18n value="datev">DATEV Buchungsstapel</option>
                    </select>
                    @if (selectedType === 'lexware') {
                      <p i18n class="mt-1 text-xs text-gray-500">
                        Das Lexware Journal muss als CSV- oder TXT-Datei mit Trennzeichen ";" exportiert sein.
                      </p>
                    }
                    @if (selectedType === 'datev') {
                      <p i18n class="mt-1 text-xs text-gray-500">
                        Der DATEV Buchungsstapel muss als CSV im Standardformat vorliegen.
                      </p>
                    }
                  </div>

                  @if (selectedType) {
                    <div>
                      <label
                        for="file"
                        class="block text-xs font-medium text-gray-700 mb-1"
                      >
                        <ng-container i18n>Export-Datei</ng-container>
                      </label>
                      <input
                        id="file"
                        type="file"
                        [accept]="selectedType === 'lexware' ? '.csv,.txt' : '.csv'"
                        (change)="onFileSelected($event)"
                        class="w-full px-2 py-1.5 text-sm border border-gray-300 rounded bg-white text-gray-900 focus:outline-none focus:ring-2 focus:ring-blue-500 file:mr-4 file:py-1 file:px-4 file:rounded file:border-0 file:bg-blue-600 file:text-white file:cursor-pointer"
                      />
                    </div>

                    @if (selectedFile()) {
                      <p i18n class="text-xs text-gray-500">
                        Ausgewählte Datei: {{ selectedFile()!.name }}
                      </p>
                    }
                  }
                </div>

                <div class="flex justify-end gap-2 mt-4">
                  <app-button
                    [disabled]="!canUpload()"
                    [loading]="uploading()"
                    (clicked)="uploadFile()"
                  >
                    <ng-container i18n>Hochladen</ng-container>
                  </app-button>
                </div>
              </div>

              <!-- Help Text -->
              <div class="bg-blue-50 border border-blue-200 rounded-lg p-4">
                <h3 i18n class="text-xs font-medium text-blue-800 mb-2">Hinweise zum Import</h3>
                <ul class="text-xs text-blue-700 list-disc list-inside space-y-1">
                  <li i18n>Die CSV-Datei muss im Format der ausgewählten Importquelle vorliegen</li>
                  <li i18n>Bereits importierte Buchungen werden automatisch erkannt und übersprungen</li>
                  <li i18n>Der Import kann nicht rückgängig gemacht werden</li>
                </ul>
              </div>
            } @else {
              <!-- Transaction Review Table -->
              @if (closedYearsCount() > 0) {
                <div class="bg-yellow-50 border border-yellow-200 rounded-lg p-3">
                  <p i18n class="text-xs text-yellow-800">
                    {{ closedYearsCount() }} Buchungen wurden ausgelassen, da die zugehörige Importperiode geschlossen ist.
                  </p>
                </div>
              }

              @if (pendingRows().length === 0) {
                <div class="bg-gray-50 border border-gray-200 rounded-lg p-6 text-center">
                  <p i18n class="text-sm text-gray-600">Es wurden keine Transaktionen gefunden.</p>
                  <div class="mt-4">
                    <app-button (clicked)="resetImport()"><ng-container i18n>Neuer Import</ng-container></app-button>
                  </div>
                </div>
              } @else {
                <div class="flex items-center justify-between mb-2">
                  <p class="text-xs text-gray-500">
                    <ng-container i18n>{{ pendingRows().length }} Transaktionen zum Importieren</ng-container>
                  </p>
                  <app-button (clicked)="resetImport()"><ng-container i18n>Neuer Import</ng-container></app-button>
                </div>

                <div class="bg-white rounded-lg border border-gray-200">
                  <table class="w-full table-fixed divide-y divide-gray-200">
                    <thead class="bg-gray-50">
                      <tr>
                        <th scope="col" class="w-[9%] px-2 py-1.5 text-left text-[10px] font-semibold uppercase tracking-wider text-gray-500">
                          <ng-container i18n>Belegdatum</ng-container>
                        </th>
                        <th scope="col" class="w-[9%] px-2 py-1.5 text-left text-[10px] font-semibold uppercase tracking-wider text-gray-500">
                          <ng-container i18n>Buchungsdatum</ng-container>
                        </th>
                        <th scope="col" class="w-[9%] px-2 py-1.5 text-right text-[10px] font-semibold uppercase tracking-wider text-gray-500">
                          <ng-container i18n>Betrag</ng-container>
                        </th>
                        <th scope="col" class="w-[6%] px-2 py-1.5 text-left text-[10px] font-semibold uppercase tracking-wider text-gray-500">
                          <ng-container i18n>S-K.</ng-container>
                        </th>
                        <th scope="col" class="w-[6%] px-2 py-1.5 text-left text-[10px] font-semibold uppercase tracking-wider text-gray-500">
                          <ng-container i18n>H-K.</ng-container>
                        </th>
                        <th scope="col" class="px-2 py-1.5 text-left text-[10px] font-semibold uppercase tracking-wider text-gray-500">
                          <ng-container i18n>Buchungstext</ng-container>
                        </th>
                        <th scope="col" class="w-[13%] px-2 py-1.5 text-left text-[10px] font-semibold uppercase tracking-wider text-gray-500">
                          <ng-container i18n>Referenz</ng-container>
                        </th>
                        <th scope="col" class="w-[15%] px-2 py-1.5 text-right text-[10px] font-semibold uppercase tracking-wider text-gray-500">
                          <ng-container i18n>Zuweisung</ng-container>
                        </th>
                      </tr>
                    </thead>
                    <tbody class="divide-y divide-gray-200 bg-white">
                      @for (row of pendingRows(); track row.transaction.journalKey) {
                        <tr class="hover:bg-gray-50 transition-colors">
                          <td class="px-2 py-1.5 text-xs text-gray-900 whitespace-nowrap">{{ formatDateShort(row.transaction.receiptFrom) }}</td>
                          <td class="px-2 py-1.5 text-xs text-gray-900 whitespace-nowrap">{{ formatDateShort(row.transaction.bookedAt) }}</td>
                          <td class="px-2 py-1.5 text-xs text-gray-900 text-right whitespace-nowrap">{{ formatCurrency(row.transaction.amount) }}</td>
                          <td class="px-2 py-1.5 text-xs text-gray-900 truncate" [title]="accountLabel(row.transaction.debitAccount, row.transaction.debitAccountName)">
                            {{ row.transaction.debitAccount }}
                          </td>
                          <td class="px-2 py-1.5 text-xs text-gray-900 truncate" [title]="accountLabel(row.transaction.creditAccount, row.transaction.creditAccountName)">
                            {{ row.transaction.creditAccount }}
                          </td>
                          <td class="px-2 py-1.5 text-xs text-gray-900 truncate" [title]="row.transaction.description">
                            {{ row.transaction.description }}
                          </td>
                          <td class="px-2 py-1.5 text-xs text-gray-900 truncate" [title]="row.transaction.reference">
                            {{ row.transaction.reference }}
                          </td>
                          <td class="px-2 py-1.5 text-right whitespace-nowrap">
                            <button
                              type="button"
                              (click)="ignoreTransaction(row)"
                              class="px-2 py-1 text-xs font-medium text-gray-600 border border-gray-300 rounded hover:bg-gray-100"
                              i18n
                            >Ignorieren</button>
                            <app-button (clicked)="openImportDialog(row)">
                              <ng-container i18n>Importieren</ng-container>
                            </app-button>
                          </td>
                        </tr>
                      }
                    </tbody>
                  </table>
                </div>
              }
            }
          </div>
        }
      </div>
    </app-page-content-layout>
  `,
})
export class JournalImportComponent implements OnInit {
  private readonly route = inject(ActivatedRoute);
  private readonly dataService = inject(JournalImportDataService);
  private readonly notifications = inject(NotificationService);
  private readonly dialog = inject(Dialog);
  /** The component's environment injector, so the dialog can resolve the route-provided data service. */
  private readonly injector = inject(Injector);

  private getOrgId(): string {
    let snapshot = this.route.snapshot;
    while (snapshot) {
      const id = snapshot.paramMap.get('orgId');
      if (id) return id;
      snapshot = snapshot.parent!;
    }
    return '';
  }

  readonly loading = signal(true);
  readonly uploading = signal(false);
  readonly accounts = signal<AccountOption[]>([]);
  readonly reservations = signal<JournalImportReservation[]>([]);
  readonly selectedFile = signal<File | null>(null);
  readonly transactions = signal<TransactionRow[] | null>(null);
  readonly closedYearsCount = signal(0);

  readonly pendingRows = computed(() =>
    (this.transactions() ?? []).filter(r => !r.imported && !r.ignored)
  );

  selectedType: '' | JournalImportType = '';

  readonly breadcrumbs: BreadcrumbItem[] = [
    { label: $localize`Journal`, path: '' },
    { label: $localize`Import` },
  ];

  private orgId = '';

  /** Template-facing formatters (the template cannot call imports directly). */
  protected readonly formatDateShort = formatDateShort;

  ngOnInit(): void {
    this.orgId = this.getOrgId();
    this.breadcrumbs[0].path = `/organizations/${this.orgId}/journal`;
    this.loading.set(false);
    this.loadAccounts();
    this.loadReservations();
  }

  private loadAccounts(): void {
    this.dataService.getAvailableAccounts(this.orgId).subscribe({
      next: (accounts) => this.accounts.set(accounts),
    });
  }

  private loadReservations(): void {
    this.dataService.getReservations(this.orgId).subscribe({
      next: (reservations) => this.reservations.set(reservations),
      error: () => this.reservations.set([]),
    });
  }

  onFileSelected(event: Event): void {
    const input = event.target as HTMLInputElement;
    if (input.files && input.files.length > 0) {
      this.selectedFile.set(input.files[0]);
    }
  }

  canUpload(): boolean {
    return !!this.selectedType && !!this.selectedFile();
  }

  uploadFile(): void {
    if (!this.canUpload()) return;

    this.uploading.set(true);

    this.dataService.uploadFile(
      this.orgId,
      this.selectedType as JournalImportType,
      this.selectedFile()!,
    ).subscribe({
      next: (result) => {
        this.uploading.set(false);
        this.closedYearsCount.set(result.closedYearsCount);
        this.transactions.set(
          result.transactions.map(t => ({
            transaction: t,
            imported: false,
            ignored: false,
          }))
        );
      },
      error: (err) => {
        this.uploading.set(false);
        this.notifications.error(this.serverErrorMessage(err, $localize`Fehler beim Hochladen der Datei`));
      },
    });
  }

  /** Bumps the transactions signal so OnPush-bound derived values re-render. */
  private touch(): void {
    this.transactions.update(rows => (rows ? [...rows] : null));
  }

  /** Opens the assignment dialog for one row; a successful import marks the row as done. */
  openImportDialog(row: TransactionRow): void {
    const dialogRef = this.dialog.open<
      JournalImportAssignmentDialogOutput,
      JournalImportAssignmentDialogInput
    >(
      JournalImportAssignmentDialogComponent,
      {
        backdropClass: 'cdk-overlay-dark-backdrop',
        width: '640px',
        data: {
          organizationId: this.orgId,
          transaction: row.transaction,
          accounts: this.accounts(),
          reservations: this.reservations(),
        },
        injector: this.injector,
      },
    );

    dialogRef.closed.subscribe((result) => {
      if (result?.imported) {
        row.imported = true;
        this.notifications.success($localize`Buchung wurde importiert`);
        this.touch();
      }
    });
  }

  /** "code (name)" for account cell tooltips; just the code when unnamed. */
  accountLabel(code: string, name: string): string {
    return name ? `${code} (${name})` : code;
  }

  formatCurrency(value: string): string {
    return new Intl.NumberFormat('de-DE', { style: 'currency', currency: 'EUR' }).format(this.parseAmount(value));
  }

  ignoreTransaction(row: TransactionRow): void {
    row.ignored = true;
    this.touch();
  }

  resetImport(): void {
    this.transactions.set(null);
    this.selectedFile.set(null);
    this.selectedType = '';
    this.closedYearsCount.set(0);
  }

  /** Extracts the server's legacy `{"error": "..."}` message when present. */
  private serverErrorMessage(err: unknown, fallback: string): string {
    const detail = (err as { error?: { error?: string } } | null | undefined)?.error?.error;
    return typeof detail === 'string' && detail ? `${fallback}: ${detail}` : fallback;
  }

  private parseAmount(value: string): number {
    const normalized = value.replace(',', '.');
    const parsed = parseFloat(normalized);
    return isNaN(parsed) ? 0 : parsed;
  }
}
