import {
  Component,
  ChangeDetectionStrategy,
  computed,
  inject,
  signal,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { FormsModule } from '@angular/forms';
import { merge, map, distinctUntilChanged, filter } from 'rxjs';
import { Decimal } from 'decimal.js';
import { Dialog } from '@angular/cdk/dialog';
import {
  PageContentLayoutComponent,
  BreadcrumbItem,
  LoadingSpinnerComponent,
  EmptyStateComponent,
  NotificationService,
} from '../../../shared/components';
import {
  ConfirmDeleteDialogComponent,
  ConfirmDeleteDialogInput,
  ConfirmDeleteDialogOutput,
} from '../../../shared/dialogs/confirm-delete-dialog/confirm-delete-dialog.component';
import { CreateReservationDialogComponent, CreateReservationDialogInput, CreateReservationDialogOutput } from '../../../shared/dialogs/create-reservation-dialog/create-reservation-dialog.component';
import { Reservation } from '../../../shared/models';
import {
  ReservationListDataService,
  ReservationRevisionRef,
  AccountRef,
} from './reservation-list.data-service';
import { HasPermissionPipe } from '../../../../lib/authz/has-permission.pipe';
import { Permissions } from '../../../../lib/authz/permissions';

function formatCurrencyValue(value: Decimal): string {
  return new Intl.NumberFormat('de-DE', { style: 'currency', currency: 'EUR' }).format(
    value.toNumber(),
  );
}

@Component({
  selector: 'app-reservation-list',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    FormsModule,
    RouterLink,
    PageContentLayoutComponent,
    LoadingSpinnerComponent,
    EmptyStateComponent,
    HasPermissionPipe,
  ],
  template: `
    <app-page-content-layout [breadcrumbs]="breadcrumbs">
      @if (Permissions.RESERVATIONS_CREATE | hasPermission) {
        <button
          layout-header-actions
          type="button"
          class="px-2 py-1 text-xs font-medium text-white bg-blue-600 rounded-lg hover:opacity-90"
          (click)="openCreateDialog()"
        >
          <ng-container i18n>Neue Reservierung</ng-container>
        </button>
      }

      <div layout-content class="flex flex-1 justify-center">
        @if (loading()) {
          <app-loading-spinner [fullPage]="true" i18n-text text="Reservierungen werden geladen..." />
        } @else if (reservations().length === 0) {
          <app-empty-state
            i18n-title title="Keine Reservierungen vorhanden"
            i18n-description description="Erstelle deine erste Reservierung, um Beträge eines Budgetkontos für geplante Ausgaben zu reservieren."
          >
            @if (Permissions.RESERVATIONS_CREATE | hasPermission) {
              <button
                type="button"
                class="px-2 py-1 text-xs font-medium text-white bg-blue-600 rounded-lg hover:opacity-90"
                (click)="openCreateDialog()"
              >
                <ng-container i18n>Erste Reservierung erstellen</ng-container>
              </button>
            }
          </app-empty-state>
        } @else {
          <div class="w-full max-w-6xl space-y-3">
            <!-- Filter -->
            <div class="flex flex-wrap items-center gap-2">
              <select
                [ngModel]="filterBudgetId()"
                (ngModelChange)="filterBudgetId.set($event)"
                class="px-2 py-1.5 text-xs border border-gray-300 rounded bg-white text-gray-900 focus:outline-none focus:ring-2 focus:ring-blue-500"
              >
                <option value="" i18n>Alle Budgets</option>
                @for (budget of budgets(); track budget.budgetId) {
                  <option [value]="budget.budgetId">{{ budget.displayName }}</option>
                }
              </select>
              <select
                [ngModel]="filterRevisionId()"
                (ngModelChange)="filterRevisionId.set($event)"
                [disabled]="!filterBudgetId()"
                class="px-2 py-1.5 text-xs border border-gray-300 rounded bg-white text-gray-900 focus:outline-none focus:ring-2 focus:ring-blue-500 disabled:opacity-50"
              >
                <option value="" i18n>Alle Revisionen</option>
                @for (ref of revisionsOfBudget(filterBudgetId()); track ref.uid) {
                  <option [value]="ref.uid">{{ ref.displayName }}</option>
                }
              </select>
              <label class="flex items-center gap-1.5 text-xs text-gray-500">
                <input
                  type="checkbox"
                  [ngModel]="showDecayed()"
                  (ngModelChange)="showDecayed.set($event)"
                  class="h-3.5 w-3.5 rounded border-gray-300 text-blue-600 focus:ring-blue-500"
                />
                <ng-container i18n>Abgelaufene anzeigen</ng-container>
              </label>
              <span class="flex-1"></span>
              <span class="text-xs text-gray-500">
                <ng-container i18n>Summe aktiv:</ng-container>
                {{ formatCurrency(totalActiveValue()) }}
              </span>
            </div>

            @if (entries().length === 0) {
              <app-empty-state
                i18n-title title="Keine Treffer"
                i18n-description description="Für die gewählten Filter existieren keine Reservierungen."
              />
            } @else {
              <div class="bg-white rounded-lg border border-gray-200">
                <div class="overflow-x-auto">
                  <table class="min-w-full divide-y divide-gray-200">
                    <thead class="bg-gray-50">
                      <tr>
                        <th scope="col" class="px-3 py-2 text-[10px] font-semibold uppercase tracking-wider text-left text-gray-500">
                          <ng-container i18n>Konto</ng-container>
                        </th>
                        <th scope="col" class="px-3 py-2 text-[10px] font-semibold uppercase tracking-wider text-left text-gray-500">
                          <ng-container i18n>Revision</ng-container>
                        </th>
                        <th scope="col" class="px-3 py-2 text-[10px] font-semibold uppercase tracking-wider text-left text-gray-500">
                          <ng-container i18n>Name</ng-container>
                        </th>
                        <th scope="col" class="px-3 py-2 text-[10px] font-semibold uppercase tracking-wider text-right text-gray-500">
                          <ng-container i18n>Wert</ng-container>
                        </th>
                        <th scope="col" class="px-3 py-2 text-[10px] font-semibold uppercase tracking-wider text-left text-gray-500">
                          <ng-container i18n>Ablauf</ng-container>
                        </th>
                        <th scope="col" class="px-3 py-2 text-[10px] font-semibold uppercase tracking-wider text-left text-gray-500">
                          <ng-container i18n>Status</ng-container>
                        </th>
                        <th scope="col" class="px-3 py-2 text-[10px] font-semibold uppercase tracking-wider text-left text-gray-500">
                          <ng-container i18n>Genehmigung</ng-container>
                        </th>
                        <th scope="col" class="px-3 py-2 text-right">
                          <span class="sr-only">Aktionen</span>
                        </th>
                      </tr>
                    </thead>
                    <tbody class="divide-y divide-gray-200 bg-white">
                      @for (reservation of entries(); track reservation.uid) {
                        <tr class="hover:bg-gray-50 transition-colors">
                          <td class="px-3 py-2 text-xs text-gray-900">{{ accountLabel(reservation.accountId) }}</td>
                          <td class="px-3 py-2 text-xs text-gray-900">{{ revisionLabel(reservation.revisionId) }}</td>
                          <td class="px-3 py-2 text-xs text-gray-900">
                            <div class="font-medium">{{ reservation.displayName }}</div>
                            <div class="text-[10px] text-gray-400">{{ reservation.slug }}</div>
                          </td>
                          <td class="px-3 py-2 text-xs text-gray-900 text-right">{{ formatCurrency(reservation.value) }}</td>
                          <td class="px-3 py-2 text-xs text-gray-900">
                            {{ reservation.decayTime ? formatDateTime(reservation.decayTime) : '-' }}
                          </td>
                          <td class="px-3 py-2 text-xs">
                            @if (reservation.isDecayed) {
                              <span class="px-1.5 py-0.5 rounded-full bg-gray-100 text-gray-500 text-[10px]" i18n>Abgelaufen</span>
                            } @else {
                              <span class="px-1.5 py-0.5 rounded-full bg-amber-100 text-amber-700 text-[10px]" i18n>Aktiv</span>
                            }
                          </td>
                          <td class="px-3 py-2 text-xs text-gray-900">
                            @if (reservation.approval) {
                              <span [title]="approvalTitle(reservation)">
                                {{ reservation.approval.date ? formatDate(reservation.approval.date) : '—' }}
                                @if (reservation.approval.by) {
                                  · {{ reservation.approval.by }}
                                }
                              </span>
                            } @else {
                              -
                            }
                          </td>
                          <td class="px-3 py-2 text-right text-xs">
                            <div class="flex items-center justify-end gap-2">
                              @if (Permissions.RESERVATIONS_UPDATE | hasPermission) {
                                <a
                                  [routerLink]="['/organizations', orgId, 'reservations', reservation.uid]"
                                  class="text-xs text-blue-600 hover:underline"
                                >
                                  <ng-container i18n>Bearbeiten</ng-container>
                                </a>
                              }
                              @if (Permissions.RESERVATIONS_DELETE | hasPermission) {
                                <button
                                  type="button"
                                  class="text-xs text-red-600 hover:underline"
                                  (click)="openDeleteDialog(reservation)"
                                >
                                  <ng-container i18n>Löschen</ng-container>
                                </button>
                              }
                            </div>
                          </td>
                        </tr>
                      }
                    </tbody>
                  </table>
                </div>
              </div>
            }
          </div>
        }
      </div>
    </app-page-content-layout>
  `,
})
export class ReservationListComponent {
  private readonly route = inject(ActivatedRoute);
  private readonly dataService = inject(ReservationListDataService);
  private readonly dialog = inject(Dialog);
  private readonly notifications = inject(NotificationService);

  orgId = '';

  readonly loading = signal(true);
  readonly reservations = signal<Reservation[]>([]);
  readonly accounts = signal<AccountRef[]>([]);
  readonly revisionRefs = signal<ReservationRevisionRef[]>([]);
  readonly Permissions = Permissions;

  readonly filterBudgetId = signal('');
  readonly filterRevisionId = signal('');
  readonly showDecayed = signal(false);

  readonly breadcrumbs: BreadcrumbItem[] = [{ label: $localize`Reservierungen` }];

  readonly budgets = computed(() => {
    const byBudget = new Map<string, string>();
    for (const ref of this.revisionRefs()) {
      if (!byBudget.has(ref.budgetId)) {
        byBudget.set(ref.budgetId, ref.displayName.split(' · ')[0]);
      }
    }
    return [...byBudget.entries()].map(([budgetId, displayName]) => ({ budgetId, displayName }));
  });

  readonly entries = computed(() => {
    const showDecayed = this.showDecayed();
    const filterBudgetId = this.filterBudgetId();
    const filterRevisionId = this.filterRevisionId();
    return this.reservations().filter((r) => {
      if (!showDecayed && r.isDecayed) {
        return false;
      }
      if (filterBudgetId && r.budgetId !== filterBudgetId) {
        return false;
      }
      if (filterRevisionId && r.revisionId !== filterRevisionId) {
        return false;
      }
      return true;
    });
  });

  readonly totalActiveValue = computed(() =>
    this.reservations()
      .filter((r) => !r.isDecayed)
      .reduce((sum, r) => sum.plus(r.value), new Decimal(0)),
  );

  constructor() {
    merge(...this.route.pathFromRoot.map((r) => r.params)).pipe(
      map((params) => params['orgId'] as string | undefined),
      filter((id): id is string => !!id),
      distinctUntilChanged(),
      takeUntilDestroyed(),
    ).subscribe((id) => {
      this.orgId = id;
      this.loading.set(true);
      this.reservations.set([]);
      this.load();
    });
  }

  private load(): void {
    this.dataService.listReservations(this.orgId).subscribe({
      next: (reservations) => {
        this.reservations.set(reservations);
        this.loading.set(false);
      },
      error: () => {
        this.notifications.error($localize`Fehler beim Laden der Reservierungen`);
        this.loading.set(false);
      },
    });
    this.dataService.listAccounts(this.orgId).subscribe({
      next: (accounts) => this.accounts.set(accounts),
      error: () => this.accounts.set([]),
    });
    this.dataService.listRevisionRefs(this.orgId).subscribe({
      next: (refs) => this.revisionRefs.set(refs),
      error: () => this.revisionRefs.set([]),
    });
  }

  revisionsOfBudget(budgetId: string): ReservationRevisionRef[] {
    return this.revisionRefs().filter((ref) => ref.budgetId === budgetId);
  }

  accountLabel(accountId: string): string {
    const account = this.accounts().find((a) => a.id === accountId);
    if (!account) {
      return accountId;
    }
    return account.code ? `${account.code} · ${account.name}` : account.name;
  }

  revisionLabel(revisionId: string): string {
    return this.revisionRefs().find((ref) => ref.uid === revisionId)?.displayName ?? revisionId;
  }

  formatCurrency(value: Decimal): string {
    return formatCurrencyValue(value);
  }

  formatDate(date: Date): string {
    return date.toLocaleDateString('de-DE');
  }

  formatDateTime(date: Date): string {
    return date.toLocaleString('de-DE');
  }

  approvalTitle(reservation: Reservation): string {
    if (!reservation.approval) {
      return '';
    }
    const parts = [
      reservation.approval.date ? this.formatDate(reservation.approval.date) : null,
      reservation.approval.by,
      reservation.approval.where,
    ].filter((p) => !!p);
    return parts.join(' · ');
  }

  openCreateDialog(): void {
    const dialogRef = this.dialog.open<CreateReservationDialogOutput, CreateReservationDialogInput>(
      CreateReservationDialogComponent,
      {
        backdropClass: 'cdk-overlay-dark-backdrop',
        width: '500px',
        data: {
          accounts: this.accounts(),
          revisionRefs: this.revisionRefs(),
        },
      },
    );

    dialogRef.closed.subscribe((result) => {
      if (!result?.confirmed || !result.params) {
        return;
      }
      this.dataService.createReservation(this.orgId, result.params).subscribe({
        next: (reservation) => {
          this.notifications.success($localize`Reservierung ${reservation.slug} erstellt`);
          this.load();
        },
        error: () => {
          this.notifications.error($localize`Fehler beim Erstellen der Reservierung`);
        },
      });
    });
  }

  openDeleteDialog(reservation: Reservation): void {
    const dialogRef = this.dialog.open<ConfirmDeleteDialogOutput, ConfirmDeleteDialogInput>(
      ConfirmDeleteDialogComponent,
      {
        backdropClass: 'cdk-overlay-dark-backdrop',
        width: '500px',
        data: {
          title: $localize`Reservierung löschen`,
          message: $localize`Möchten Sie die Reservierung wirklich löschen? Zugewiesene Transaktionszuweisungen behalten ihre Werte.`,
          itemName: reservation.displayName,
        },
      },
    );

    dialogRef.closed.subscribe((result) => {
      if (result?.confirmed) {
        this.dataService
          .deleteReservation(this.orgId, reservation.uid)
          .subscribe({
            next: () => {
              this.reservations.update((list) => list.filter((r) => r.uid !== reservation.uid));
            },
            error: () => {
              this.notifications.error($localize`Fehler beim Löschen der Reservierung`);
            },
          });
      }
    });
  }
}
