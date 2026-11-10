import {
  Component,
  ChangeDetectionStrategy,
  inject,
  signal,
} from '@angular/core';
import { DIALOG_DATA, DialogRef } from '@angular/cdk/dialog';
import { FormsModule } from '@angular/forms';
import { OverlayModule } from '@angular/cdk/overlay';
import { FontAwesomeModule } from '@fortawesome/angular-fontawesome';
import { faAngleDown, faAngleUp } from '@fortawesome/free-solid-svg-icons';
import { Decimal } from 'decimal.js';
import { ButtonComponent } from '../../components';
import { AccountHierarchyService } from '../../services/account-hierarchy.service';
import { parseDateInput } from '../../utils';
import {
  AccountRef,
  ReservationRevisionRef,
  CreateReservationParams,
} from '../../../routes/reservations/reservation-list/reservation-list.data-service';

export interface CreateReservationDialogInput {
  accounts: AccountRef[];
  revisionRefs: ReservationRevisionRef[];
}

export interface CreateReservationDialogOutput {
  confirmed: boolean;
  params?: CreateReservationParams;
}

@Component({
  selector: 'app-create-reservation-dialog',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [FormsModule, OverlayModule, FontAwesomeModule, ButtonComponent],
  template: `
    <div class="bg-white rounded-lg shadow-xl p-4 max-h-[90vh] overflow-y-auto">
      <h2 i18n class="text-sm font-semibold text-gray-900 mb-3">
        Reservierung erstellen
      </h2>

      <div class="space-y-3">
        <div>
          <label for="reservation-budget" class="block text-xs font-medium text-gray-700 mb-1">
            <ng-container i18n>Budget</ng-container>
          </label>
          <select
            id="reservation-budget"
            [(ngModel)]="budgetId"
            class="w-full px-2 py-1.5 text-sm border border-gray-300 rounded bg-white text-gray-900 focus:outline-none focus:ring-2 focus:ring-blue-500"
          >
            <option value="" i18n>Budget auswählen...</option>
            @for (budget of budgets; track budget.budgetId) {
              <option [value]="budget.budgetId">{{ budget.displayName }}</option>
            }
          </select>
        </div>

        <div>
          <label for="reservation-revision" class="block text-xs font-medium text-gray-700 mb-1">
            <ng-container i18n>Revision</ng-container>
          </label>
          <select
            id="reservation-revision"
            [(ngModel)]="revisionId"
            [disabled]="!budgetId"
            class="w-full px-2 py-1.5 text-sm border border-gray-300 rounded bg-white text-gray-900 focus:outline-none focus:ring-2 focus:ring-blue-500 disabled:opacity-50"
          >
            <option value="" i18n>Revision auswählen...</option>
            @for (ref of revisionsOfBudget(); track ref.uid) {
              <option [value]="ref.uid">{{ ref.displayName }}</option>
            }
          </select>
        </div>

        <div>
          <label class="block text-xs font-medium text-gray-700 mb-1">
            <ng-container i18n>Konto</ng-container>
          </label>
          <div class="relative">
            <button
              type="button"
              class="w-full flex items-center justify-between gap-2 px-2 py-1.5 text-sm border border-gray-300 rounded bg-white text-gray-900 focus:outline-none focus:ring-2 focus:ring-blue-500 cursor-pointer"
              [class.!border-blue-600]="showAccountDropdown()"
              cdkOverlayOrigin
              #accountsTrigger="cdkOverlayOrigin"
              (click)="showAccountDropdown.set(!showAccountDropdown())"
            >
              <span [class.text-gray-400]="!accountId">
                {{ selectedAccountLabel() || auswahlPlaceholder }}
              </span>
              <fa-icon [icon]="showAccountDropdown() ? faAngleUp : faAngleDown" class="text-[10px]"></fa-icon>
            </button>
            <ng-template
              cdkConnectedOverlay
              [cdkConnectedOverlayOrigin]="accountsTrigger"
              [cdkConnectedOverlayOpen]="showAccountDropdown()"
              [cdkConnectedOverlayOffsetY]="4"
              [cdkConnectedOverlayHasBackdrop]="true"
              [cdkConnectedOverlayBackdropClass]="'cdk-overlay-transparent-backdrop'"
              (backdropClick)="showAccountDropdown.set(false)"
            >
              <div class="bg-white border border-gray-300 rounded shadow-lg max-h-72 overflow-y-auto min-w-[400px]">
                <table class="w-full text-xs">
                  <tbody>
                    @for (account of hierarchicalAccounts; track account.id) {
                      <tr
                        class="hover:bg-gray-50 transition-colors"
                        [class.cursor-pointer]="isSelectable(account)"
                        [class.opacity-40]="!isSelectable(account)"
                        (click)="isSelectable(account) && selectAccount(account)"
                      >
                        <td class="px-2.5 py-1.5 text-gray-900">
                          <span [style.padding-left.px]="account.depth * 16">
                            {{ account.depth > 0 ? '└─ ' : '' }}{{ account.code }} | {{ account.name }}
                          </span>
                          @if (!isSelectable(account)) {
                            <span class="ml-1.5 text-[10px] text-gray-400" i18n>Sammelkonto</span>
                          }
                        </td>
                        <td class="px-2.5 py-1.5 w-8 text-center">
                          <input
                            type="radio"
                            name="reservation-account"
                            class="cursor-pointer"
                            [disabled]="!isSelectable(account)"
                            [checked]="accountId === account.id"
                            (click)="$event.stopPropagation()"
                            (change)="selectAccount(account)"
                          />
                        </td>
                      </tr>
                    }
                  </tbody>
                </table>
              </div>
            </ng-template>
          </div>
        </div>

        <div>
          <label for="reservation-name" class="block text-xs font-medium text-gray-700 mb-1">
            <ng-container i18n>Name</ng-container>
          </label>
          <input
            id="reservation-name"
            type="text"
            [(ngModel)]="displayName"
            autocomplete="off"
            class="w-full px-2 py-1.5 text-sm border border-gray-300 rounded bg-white text-gray-900 focus:outline-none focus:ring-2 focus:ring-blue-500"
          />
          <p i18n class="text-xs text-gray-500 mt-1">
            Die Reservierung erhält automatisch einen Namen im Format JJJJ-XX.
          </p>
        </div>

        <div class="grid grid-cols-2 gap-3">
          <div>
            <label for="reservation-value" class="block text-xs font-medium text-gray-700 mb-1">
              <ng-container i18n>Wert (€)</ng-container>
            </label>
            <input
              id="reservation-value"
              type="text"
              [(ngModel)]="value"
              autocomplete="off"
              placeholder="0,00"
              class="w-full px-2 py-1.5 text-sm border border-gray-300 rounded bg-white text-gray-900 focus:outline-none focus:ring-2 focus:ring-blue-500"
            />
          </div>
          <div>
            <label for="reservation-decay" class="block text-xs font-medium text-gray-700 mb-1">
              <ng-container i18n>Läuft ab am</ng-container>
            </label>
            <input
              id="reservation-decay"
              type="date"
              [(ngModel)]="decayDate"
              class="w-full px-2 py-1.5 text-sm border border-gray-300 rounded bg-white text-gray-900 focus:outline-none focus:ring-2 focus:ring-blue-500"
              [class.border-red-300]="decayDate.length > 0 && !isDecayDateValid()"
            />
          </div>
        </div>

        <!-- Owners -->
        <div class="border-t border-gray-100 pt-3">
          <label class="block text-xs font-medium text-gray-700 mb-1">
            <ng-container i18n>Verantwortliche</ng-container>
          </label>
          <p i18n class="text-xs text-gray-500 mb-2">
            Freitext-Einträge, denen die Reservierung intern zugeordnet ist.
          </p>
          <div class="space-y-2">
            @for (owner of owners; track $index) {
              <div class="flex items-center gap-2">
                <input
                  type="text"
                  [(ngModel)]="owners[$index]"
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
            class="mt-2 px-2 py-1 text-xs font-medium text-blue-600 border border-blue-600 rounded-lg hover:bg-blue-50"
          >
            <ng-container i18n>+ Verantwortlichen hinzufügen</ng-container>
          </button>
        </div>

        <!-- Approval -->
        <div class="border-t border-gray-100 pt-3">
          <label class="block text-xs font-medium text-gray-700 mb-1">
            <ng-container i18n>Genehmigung</ng-container>
          </label>
          <p i18n class="text-xs text-gray-500 mb-2">
            Optional: wann, von wem und wo die Reservierung genehmigt wurde (Freitext).
          </p>
          <div class="grid grid-cols-3 gap-3">
            <div>
              <label for="reservation-approval-date" class="block text-xs font-medium text-gray-500 mb-1">
                <ng-container i18n>Datum</ng-container>
              </label>
              <input
                id="reservation-approval-date"
                type="date"
                [(ngModel)]="approvalDate"
                class="w-full px-2 py-1.5 text-sm border border-gray-300 rounded bg-white text-gray-900 focus:outline-none focus:ring-2 focus:ring-blue-500"
                [class.border-red-300]="approvalDate.length > 0 && !isApprovalDateValid()"
              />
            </div>
            <div>
              <label for="reservation-approval-by" class="block text-xs font-medium text-gray-500 mb-1">
                <ng-container i18n>Von</ng-container>
              </label>
              <input
                id="reservation-approval-by"
                type="text"
                [(ngModel)]="approvalBy"
                class="w-full px-2 py-1.5 text-sm border border-gray-300 rounded bg-white text-gray-900 focus:outline-none focus:ring-2 focus:ring-blue-500"
              />
            </div>
            <div>
              <label for="reservation-approval-where" class="block text-xs font-medium text-gray-500 mb-1">
                <ng-container i18n>Wo</ng-container>
              </label>
              <input
                id="reservation-approval-where"
                type="text"
                [(ngModel)]="approvalWhere"
                class="w-full px-2 py-1.5 text-sm border border-gray-300 rounded bg-white text-gray-900 focus:outline-none focus:ring-2 focus:ring-blue-500"
              />
            </div>
          </div>
        </div>
      </div>

      <div class="flex justify-end gap-2 mt-4">
        <app-button variant="secondary" (clicked)="cancel()">
          <ng-container i18n>Abbrechen</ng-container>
        </app-button>
        <app-button variant="primary" [disabled]="!isValid()" (clicked)="submit()">
          <ng-container i18n>Erstellen</ng-container>
        </app-button>
      </div>
    </div>
  `,
})
export class CreateReservationDialogComponent {
  private readonly dialogRef = inject(DialogRef<CreateReservationDialogOutput>);
  public readonly data = inject(DIALOG_DATA) as CreateReservationDialogInput;
  private readonly hierarchy = inject(AccountHierarchyService);

  faAngleDown = faAngleDown;
  faAngleUp = faAngleUp;

  budgetId = '';
  revisionId = '';
  accountId = '';
  displayName = '';
  value = '';
  /** YYYY-MM-DD as delivered by the native date inputs; '' = unset. */
  decayDate = '';
  owners: string[] = [];
  approvalDate = '';
  approvalBy = '';
  approvalWhere = '';

  readonly showAccountDropdown = signal(false);
  readonly creating = signal(false);

  readonly auswahlPlaceholder = $localize`Konto auswählen...`;

  /** Accounts in canonical hierarchy order (containers shown for structure). */
  readonly hierarchicalAccounts = this.hierarchy.index(this.data.accounts).ordered;

  readonly budgets = (() => {
    const byBudget = new Map<string, string>();
    for (const ref of this.data.revisionRefs) {
      if (!byBudget.has(ref.budgetId)) {
        byBudget.set(ref.budgetId, ref.displayName.split(' · ')[0]);
      }
    }
    return [...byBudget.entries()].map(([budgetId, displayName]) => ({ budgetId, displayName }));
  })();

  /** Revisions of the currently selected budget (plain method: re-read on
   * every change detection, since budgetId is a plain ngModel field). */
  revisionsOfBudget(): ReservationRevisionRef[] {
    return this.data.revisionRefs.filter((ref) => ref.budgetId === this.budgetId);
  }

  /** Only leaf accounts can be reserved; containers structure the menu. */
  isSelectable(account: AccountRef & { depth: number }): boolean {
    return !account.isContainer;
  }

  selectAccount(account: AccountRef & { depth: number }): void {
    if (!this.isSelectable(account)) {
      return;
    }
    this.accountId = account.id;
    this.showAccountDropdown.set(false);
  }

  selectedAccountLabel(): string {
    const account = this.data.accounts.find((a) => a.id === this.accountId);
    if (!account) {
      return '';
    }
    return `${account.code} | ${account.name}`;
  }

  isDecayDateValid(): boolean {
    return parseDateInput(this.decayDate) !== null;
  }

  isApprovalDateValid(): boolean {
    return parseDateInput(this.approvalDate) !== null;
  }

  hasApproval(): boolean {
    return this.approvalDate.length > 0 || this.approvalBy.trim().length > 0 || this.approvalWhere.trim().length > 0;
  }

  isValid(): boolean {
    return !!this.budgetId
      && !!this.revisionId
      && !!this.accountId
      && this.displayName.trim().length > 0
      && this.isValidValue()
      && (this.decayDate.length === 0 || this.isDecayDateValid())
      && (this.approvalDate.length === 0 || this.isApprovalDateValid());
  }

  private isValidValue(): boolean {
    const parsed = parseFloat(this.value.replace(',', '.'));
    return !Number.isNaN(parsed);
  }

  addOwner(): void {
    this.owners.push('');
  }

  removeOwner(index: number): void {
    this.owners.splice(index, 1);
  }

  submit(): void {
    if (!this.isValid() || this.creating()) {
      return;
    }
    const decayDate = this.isDecayDateValid() ? parseDateInput(this.decayDate) : null;
    const approvalDate = this.isApprovalDateValid() ? parseDateInput(this.approvalDate) : null;
    this.creating.set(true);
    this.dialogRef.close({
      confirmed: true,
      params: {
        budgetId: this.budgetId,
        revisionId: this.revisionId,
        accountId: this.accountId,
        displayName: this.displayName.trim(),
        value: new Decimal(parseFloat(this.value.replace(',', '.'))).toFixed(2),
        decayTime: decayDate ? new Date(decayDate).toISOString() : null,
        owners: this.owners.map((o) => o.trim()).filter((o) => o.length > 0),
        approval: this.hasApproval()
          ? {
              date: approvalDate,
              by: this.approvalBy.trim(),
              where: this.approvalWhere.trim(),
            }
          : null,
      },
    });
  }

  cancel(): void {
    this.dialogRef.close({ confirmed: false });
  }
}
