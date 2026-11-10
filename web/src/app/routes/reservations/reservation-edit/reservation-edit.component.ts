import {
  Component,
  ChangeDetectionStrategy,
  inject,
  signal,
  OnInit,
  OnDestroy,
} from '@angular/core';
import { ActivatedRoute, Router } from '@angular/router';
import { FormsModule } from '@angular/forms';
import { Decimal } from 'decimal.js';
import { Subject } from 'rxjs';
import { debounceTime, distinctUntilChanged, filter, takeUntil } from 'rxjs/operators';
import { Dialog } from '@angular/cdk/dialog';
import {
  PageContentLayoutComponent,
  BreadcrumbItem,
  ButtonComponent,
  LoadingSpinnerComponent,
  NotificationService,
} from '../../../shared/components';
import {
  ConfirmDeleteDialogComponent,
  ConfirmDeleteDialogInput,
  ConfirmDeleteDialogOutput,
} from '../../../shared/dialogs/confirm-delete-dialog/confirm-delete-dialog.component';
import { Reservation, ReservationApproval } from '../../../shared/models';
import {
  ReservationEditDataService,
  UpdateReservationPayload,
} from './reservation-edit.data-service';
import { formatDateDDMMYYYY, parseDateDDMMYYYY } from '../../../shared/utils';
import { HasPermissionPipe } from '../../../../lib/authz/has-permission.pipe';
import { Permissions } from '../../../../lib/authz/permissions';

@Component({
  selector: 'app-reservation-edit',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    FormsModule,
    PageContentLayoutComponent,
    ButtonComponent,
    LoadingSpinnerComponent,
    HasPermissionPipe,
  ],
  template: `
    <app-page-content-layout [breadcrumbs]="breadcrumbs">
      <div layout-header-actions class="flex gap-2">
        @if (Permissions.RESERVATIONS_DELETE | hasPermission) {
          <app-button variant="secondary" (clicked)="openDeleteDialog()">
            <ng-container i18n>Löschen</ng-container>
          </app-button>
        }
        <app-button variant="secondary" (clicked)="cancel()">
          <ng-container i18n>Fertig</ng-container>
        </app-button>
      </div>

      <div layout-content class="flex flex-1 justify-center">
        @if (loading()) {
          <app-loading-spinner [fullPage]="true" i18n-text text="Reservierung wird geladen..." />
        } @else if (reservation()) {
          <div class="w-full max-w-4xl space-y-3">
            <!-- Context -->
            <div class="bg-white rounded-lg border border-gray-200 p-4">
              <div class="flex items-center justify-between">
                <div class="text-xs text-gray-500">
                  <ng-container i18n>Konto</ng-container>: <span class="text-gray-900">{{ accountLabel() }}</span>
                  · <ng-container i18n>Revision</ng-container>: <span class="text-gray-900">{{ revisionLabel() }}</span>
                </div>
                @if (reservation()!.isDecayed) {
                  <span class="px-1.5 py-0.5 rounded-full bg-gray-100 text-gray-500 text-[10px]" i18n>Abgelaufen</span>
                } @else {
                  <span class="px-1.5 py-0.5 rounded-full bg-amber-100 text-amber-700 text-[10px]" i18n>Aktiv</span>
                }
              </div>
            </div>

            <!-- Basic info -->
            <div class="bg-white rounded-lg border border-gray-200 p-4">
              <h2 i18n class="text-sm font-semibold text-gray-900 mb-4">
                Reservierung
              </h2>
              <div class="space-y-3">
                <div>
                  <label for="displayName" class="block text-xs font-medium text-gray-500 mb-1">
                    <ng-container i18n>Name *</ng-container>
                  </label>
                  <input
                    id="displayName"
                    type="text"
                    [(ngModel)]="displayName"
                    (ngModelChange)="onFormChanged()"
                    class="w-full px-2 py-1.5 text-sm border border-gray-300 rounded bg-white text-gray-900 focus:outline-none focus:ring-2 focus:ring-blue-500"
                  />
                </div>
                <div>
                  <label for="displayDescription" class="block text-xs font-medium text-gray-500 mb-1">
                    <ng-container i18n>Beschreibung</ng-container>
                  </label>
                  <textarea
                    id="displayDescription"
                    [(ngModel)]="displayDescription"
                    (ngModelChange)="onFormChanged()"
                    rows="2"
                    class="w-full px-2 py-1.5 text-sm border border-gray-300 rounded bg-white text-gray-900 focus:outline-none focus:ring-2 focus:ring-blue-500 resize-none"
                  ></textarea>
                </div>
                <div class="grid grid-cols-2 gap-3">
                  <div>
                    <label for="value" class="block text-xs font-medium text-gray-500 mb-1">
                      <ng-container i18n>Wert (€) *</ng-container>
                    </label>
                    <input
                      id="value"
                      type="text"
                      [(ngModel)]="value"
                      (ngModelChange)="onFormChanged()"
                      placeholder="0,00"
                      class="w-full px-2 py-1.5 text-sm border border-gray-300 rounded bg-white text-gray-900 focus:outline-none focus:ring-2 focus:ring-blue-500"
                    />
                  </div>
                  <div>
                    <label for="decayTime" class="block text-xs font-medium text-gray-500 mb-1">
                      <ng-container i18n>Läuft ab am (TT-MM-JJJJ)</ng-container>
                    </label>
                    <input
                      id="decayTime"
                      type="text"
                      [(ngModel)]="decayTime"
                      (ngModelChange)="onFormChanged()"
                      placeholder="TT-MM-JJJJ"
                      class="w-full px-2 py-1.5 text-sm border border-gray-300 rounded bg-white text-gray-900 focus:outline-none focus:ring-2 focus:ring-blue-500"
                      [class.border-red-300]="decayTime.length > 0 && !isDecayTimeValid()"
                    />
                    <p i18n class="text-xs text-gray-500 mt-1">
                      Nach diesem Zeitpunkt gilt die Reservierung als abgelaufen. Leer bedeutet: läuft nie ab.
                    </p>
                  </div>
                </div>
              </div>
            </div>

            <!-- Owners -->
            <div class="bg-white rounded-lg border border-gray-200 p-4">
              <h2 i18n class="text-sm font-semibold text-gray-900 mb-2">
                Verantwortliche
              </h2>
              <p i18n class="text-xs text-gray-500 mb-3">
                Freitext-Einträge, denen die Reservierung intern zugeordnet ist.
              </p>
              @if (owners.length === 0) {
                <p i18n class="text-xs text-gray-400 mb-2">Keine Verantwortlichen eingetragen.</p>
              }
              <div class="space-y-2">
                @for (owner of owners; track $index) {
                  <div class="flex items-center gap-2">
                    <input
                      type="text"
                      [(ngModel)]="owners[$index]"
                      (ngModelChange)="onFormChanged()"
                      class="flex-1 px-2 py-1.5 text-sm border border-gray-300 rounded bg-white text-gray-900 focus:outline-none focus:ring-2 focus:ring-blue-500"
                    />
                    <button
                      type="button"
                      (click)="removeOwner($index)"
                      class="px-2 py-1.5 text-xs text-red-600 hover:underline"
                    >
                      <ng-container i18n>Entfernen</ng-container>
                    </button>
                  </div>
                }
              </div>
              <button
                type="button"
                (click)="addOwner()"
                class="mt-3 px-2 py-1 text-xs font-medium text-blue-600 border border-blue-600 rounded-lg hover:bg-blue-50"
              >
                <ng-container i18n>+ Verantwortlichen hinzufügen</ng-container>
              </button>
            </div>

            <!-- Approval -->
            <div class="bg-white rounded-lg border border-gray-200 p-4">
              <h2 i18n class="text-sm font-semibold text-gray-900 mb-2">
                Genehmigung
              </h2>
              <p i18n class="text-xs text-gray-500 mb-3">
                Optional: wann, von wem und wo die Reservierung genehmigt wurde (Freitext).
              </p>
              <div class="grid grid-cols-3 gap-3">
                <div>
                  <label for="approvalDate" class="block text-xs font-medium text-gray-500 mb-1">
                    <ng-container i18n>Datum (TT-MM-JJJJ)</ng-container>
                  </label>
                  <input
                    id="approvalDate"
                    type="text"
                    [(ngModel)]="approvalDate"
                    (ngModelChange)="onFormChanged()"
                    placeholder="TT-MM-JJJJ"
                    class="w-full px-2 py-1.5 text-sm border border-gray-300 rounded bg-white text-gray-900 focus:outline-none focus:ring-2 focus:ring-blue-500"
                    [class.border-red-300]="approvalDate.length > 0 && !isApprovalDateValid()"
                  />
                </div>
                <div>
                  <label for="approvalBy" class="block text-xs font-medium text-gray-500 mb-1">
                    <ng-container i18n>Von</ng-container>
                  </label>
                  <input
                    id="approvalBy"
                    type="text"
                    [(ngModel)]="approvalBy"
                    (ngModelChange)="onFormChanged()"
                    class="w-full px-2 py-1.5 text-sm border border-gray-300 rounded bg-white text-gray-900 focus:outline-none focus:ring-2 focus:ring-blue-500"
                  />
                </div>
                <div>
                  <label for="approvalWhere" class="block text-xs font-medium text-gray-500 mb-1">
                    <ng-container i18n>Wo</ng-container>
                  </label>
                  <input
                    id="approvalWhere"
                    type="text"
                    [(ngModel)]="approvalWhere"
                    (ngModelChange)="onFormChanged()"
                    class="w-full px-2 py-1.5 text-sm border border-gray-300 rounded bg-white text-gray-900 focus:outline-none focus:ring-2 focus:ring-blue-500"
                  />
                </div>
              </div>
            </div>

            <!-- Metadata -->
            <div i18n class="text-xs text-gray-500">
              Erstellt: {{ formatDate(reservation()!.createdAt) }} ·
              Zuletzt aktualisiert: {{ formatDate(reservation()!.updatedAt) }}
            </div>
            @if (saving()) {
              <div i18n class="text-xs text-blue-500">Speichern…</div>
            }
          </div>
        }
      </div>
    </app-page-content-layout>
  `,
})
export class ReservationEditComponent implements OnInit, OnDestroy {
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  private readonly dataService = inject(ReservationEditDataService);
  private readonly notifications = inject(NotificationService);
  private readonly dialog = inject(Dialog);

  readonly loading = signal(true);
  readonly saving = signal(false);
  readonly reservation = signal<Reservation | null>(null);
  readonly Permissions = Permissions;

  readonly accountLabel = signal('');
  readonly revisionLabel = signal('');

  displayName = '';
  displayDescription = '';
  value = '';
  decayTime = '';
  owners: string[] = [];
  approvalDate = '';
  approvalBy = '';
  approvalWhere = '';

  readonly breadcrumbs: BreadcrumbItem[] = [
    { label: $localize`Reservierungen`, path: '' },
    { label: $localize`Bearbeiten` },
  ];

  private orgId = '';
  private uid = '';

  /** Emits a form snapshot on every user edit; debounced autosave below. */
  private readonly formChanged$ = new Subject<string>();
  private readonly destroy$ = new Subject<void>();
  private loaded = false;

  private getOrgId(): string {
    let snapshot = this.route.snapshot;
    while (snapshot) {
      const id = snapshot.paramMap.get('orgId');
      if (id) return id;
      snapshot = snapshot.parent!;
    }
    return '';
  }

  ngOnInit(): void {
    this.orgId = this.getOrgId();
    this.breadcrumbs[0].path = `/organizations/${this.orgId}/reservations`;
    this.uid = this.route.snapshot.paramMap.get('reservationId') || '';
    if (this.uid) {
      this.loadReservation();
      this.setupAutoSave();
    }
  }

  ngOnDestroy(): void {
    this.destroy$.next();
    this.destroy$.complete();
  }

  private setupAutoSave(): void {
    this.formChanged$.pipe(
      takeUntil(this.destroy$),
      debounceTime(500),
      distinctUntilChanged((prev, curr) => prev === curr),
      filter(() => this.loaded && this.isValid()),
    ).subscribe(() => this.save());
  }

  onFormChanged(): void {
    this.formChanged$.next(JSON.stringify(this.formSnapshot()));
  }

  private formSnapshot(): UpdateReservationPayload {
    const decayDate = this.isDecayTimeValid() ? parseDateDDMMYYYY(this.decayTime) : null;
    const approvalDate = this.isApprovalDateValid() ? parseDateDDMMYYYY(this.approvalDate) : null;
    return {
      displayName: this.displayName.trim(),
      displayDescription: this.displayDescription.trim(),
      value: this.value,
      decayTime: decayDate ? decayDate.toISOString() : null,
      owners: this.owners.map((o) => o.trim()).filter((o) => o.length > 0),
      approval: this.hasApproval()
        ? {
            date: approvalDate,
            by: this.approvalBy.trim(),
            where: this.approvalWhere.trim(),
          }
        : null,
      etag: this.reservation()?.etag ?? '',
    };
  }

  isDecayTimeValid(): boolean {
    return parseDateDDMMYYYY(this.decayTime) !== null;
  }

  isApprovalDateValid(): boolean {
    return parseDateDDMMYYYY(this.approvalDate) !== null;
  }

  private hasApproval(): boolean {
    return !!this.approvalDate || this.approvalBy.trim().length > 0 || this.approvalWhere.trim().length > 0;
  }

  private loadReservation(): void {
    this.dataService.getReservation(this.orgId, this.uid).subscribe({
      next: (detail) => {
        this.applyReservation(detail.reservation);
        this.accountLabel.set(detail.accountLabel);
        this.revisionLabel.set(detail.revisionLabel);
        this.loaded = true;
        this.loading.set(false);
      },
      error: () => {
        this.notifications.error($localize`Fehler beim Laden der Reservierung`);
        this.loading.set(false);
      },
    });
  }

  private applyReservation(reservation: Reservation): void {
    this.reservation.set(reservation);
    this.displayName = reservation.displayName;
    this.displayDescription = reservation.displayDescription;
    this.value = reservation.value.toDecimalPlaces(2).toFixed(2).replace('.', ',');
    this.decayTime = reservation.decayTime ? formatDateDDMMYYYY(reservation.decayTime) : '';
    this.owners = [...reservation.owners];
    this.approvalDate = reservation.approval?.date ? formatDateDDMMYYYY(reservation.approval.date) : '';
    this.approvalBy = reservation.approval?.by ?? '';
    this.approvalWhere = reservation.approval?.where ?? '';
  }

  isValid(): boolean {
    return this.displayName.trim().length > 0
      && !Number.isNaN(parseFloat(this.value.replace(',', '.')))
      && (this.decayTime.length === 0 || this.isDecayTimeValid())
      && (this.approvalDate.length === 0 || this.isApprovalDateValid());
  }

  addOwner(): void {
    this.owners.push('');
    this.onFormChanged();
  }

  removeOwner(index: number): void {
    this.owners.splice(index, 1);
    this.onFormChanged();
  }

  private save(): void {
    if (!this.isValid() || this.saving()) {
      return;
    }

    this.saving.set(true);
    this.dataService.updateReservation(this.orgId, this.uid, this.formSnapshot()).subscribe({
      next: (updated) => {
        this.applyReservation(updated);
        this.saving.set(false);
      },
      error: (err) => {
        this.saving.set(false);
        if (err?.status === 409) {
          // Etag mismatch: someone else changed the reservation meanwhile.
          this.notifications.error($localize`Die Reservierung wurde zwischenzeitlich geändert. Die aktuellen Werte werden neu geladen.`);
          this.loadReservation();
        } else {
          this.notifications.error($localize`Fehler beim Speichern der Reservierung`);
        }
      },
    });
  }

  openDeleteDialog(): void {
    const reservation = this.reservation();
    if (!reservation) {
      return;
    }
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
          .deleteReservation(this.orgId, this.uid)
          .subscribe({
            next: () => this.cancel(),
            error: () => {
              this.notifications.error($localize`Fehler beim Löschen der Reservierung`);
            },
          });
      }
    });
  }

  cancel(): void {
    this.router.navigate(['/organizations', this.orgId, 'reservations']);
  }

  formatDate(date: Date): string {
    return date.toLocaleString('de-DE');
  }
}
