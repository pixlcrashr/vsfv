import {
  Component,
  ChangeDetectionStrategy,
  ElementRef,
  Injector,
  inject,
  signal,
  computed,
  effect,
  viewChild,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { Subject, debounceTime, merge, map, distinctUntilChanged, filter } from 'rxjs';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { Dialog, DialogRef } from '@angular/cdk/dialog';
import {
  CdkDrag,
  CdkDragDrop,
  CdkDragHandle,
  CdkDropList,
  moveItemInArray,
} from '@angular/cdk/drag-drop';
import {
  PageContentLayoutComponent,
  BreadcrumbItem,
  ButtonComponent,
  StatusBadgeComponent,
  EmptyStateComponent,
  NotificationService,
} from '../../../shared/components';
import { formatDateShort } from '../../../shared/utils';
import {
  JournalEntry,
  JournalAssignmentStatus,
} from './journal-list.data-service';
import {
  JOURNAL_FILTER_FIELDS,
  JournalComparator,
  JournalFilterCondition,
  JournalFilterField,
  JournalFilterFieldDef,
  JournalFilterValueType,
  JournalLogic,
  JournalOrderField,
  JournalQuery,
  JournalSortDirection,
  JournalSortField,
  isJournalConditionComplete,
  journalFilterField,
  journalQueryKey,
} from './journal-list.query';
import { JournalListQueryService } from './journal-list.query-service';
import {
  TransactionDetailDialogComponent,
  TransactionDetailDialogInput,
  TransactionDetailDialogOutput,
} from '../../transactions/transaction-edit/transaction-detail-dialog.component';
import { HasPermissionPipe } from '../../../../lib/authz/has-permission.pipe';
import { Permissions } from '../../../../lib/authz/permissions';

@Component({
  selector: 'app-journal-list',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    FormsModule,
    RouterLink,
    CdkDropList,
    CdkDrag,
    CdkDragHandle,
    PageContentLayoutComponent,
    ButtonComponent,
    StatusBadgeComponent,
    EmptyStateComponent,
    HasPermissionPipe,
  ],
  template: `
    <app-page-content-layout [breadcrumbs]="breadcrumbs">
      @if (Permissions.JOURNAL_IMPORT | hasPermission) {
        <a
          layout-header-actions
          [routerLink]="['/organizations', orgId, 'journal', 'import']"
          class="px-2 py-1 text-xs font-medium text-white bg-blue-600 rounded-lg hover:opacity-90"
        >
          <ng-container i18n>Import</ng-container>
        </a>
      }

      <div layout-content class="flex flex-1 justify-center">
          <div class="w-full space-y-3">
            <div class="bg-white rounded-lg border border-gray-200 px-3 py-2.5">
              <div class="space-y-1.5">
                @if (filters().length > 0) {
                  <div
                    role="group"
                    i18n-aria-label
                    aria-label="Aktive Filter"
                    class="flex flex-wrap items-center gap-1.5"
                  >
                    @for (condition of filters(); track condition.id; let index = $index) {
                      <div
                        [attr.title]="isComplete(condition) ? null : incompleteConditionHint"
                        [class]="
                          isComplete(condition)
                            ? 'border-transparent'
                            : 'border-dashed border-amber-400 dark:border-amber-500'
                        "
                        class="flex items-center gap-0.5 rounded border bg-gray-100 px-0.5 text-xs text-gray-900"
                      >
                        <select
                          [ngModel]="index === 0 ? 'and' : condition.logic"
                          [disabled]="index === 0"
                          (ngModelChange)="setFilterLogic(condition.id, $event)"
                          i18n-aria-label
                          aria-label="Verknüpfung mit den vorherigen Filtern"
                          class="h-6 rounded border-0 bg-transparent px-1 text-xs font-medium text-gray-700 focus:outline-none focus:ring-2 focus:ring-blue-500 disabled:text-gray-400 disabled:cursor-default dark:text-gray-300 dark:disabled:text-gray-500"
                        >
                          <option i18n value="and">UND</option>
                          <option i18n value="or">ODER</option>
                        </select>
                        <select
                          [ngModel]="condition.field"
                          (ngModelChange)="setFilterField(condition.id, $event)"
                          i18n-aria-label
                          aria-label="Feld"
                          class="h-6 rounded border-0 bg-transparent px-1 text-xs text-gray-900 focus:outline-none focus:ring-2 focus:ring-blue-500"
                        >
                          @for (field of filterFields; track field.id) {
                            <option [value]="field.id">{{ field.label }}</option>
                          }
                        </select>
                        <select
                          [ngModel]="condition.comparator"
                          (ngModelChange)="setFilterComparator(condition.id, $event)"
                          i18n-aria-label
                          aria-label="Vergleich"
                          class="h-6 rounded border-0 bg-transparent px-1 text-xs text-gray-900 focus:outline-none focus:ring-2 focus:ring-blue-500"
                        >
                          @for (comparator of comparatorsOf(condition.field); track comparator) {
                            <option [value]="comparator">{{ comparatorLabel(comparator) }}</option>
                          }
                        </select>
                        @switch (valueTypeOf(condition.field)) {
                          @case ('date') {
                            <input
                              type="date"
                              [ngModel]="condition.value"
                              (ngModelChange)="setFilterValue(condition.id, $event)"
                              i18n-aria-label
                              aria-label="Wert"
                              class="h-6 w-28 rounded border-0 bg-transparent px-1 text-xs text-gray-900 focus:outline-none focus:ring-2 focus:ring-blue-500"
                            />
                          }
                          @case ('number') {
                            <input
                              type="text"
                              inputmode="decimal"
                              placeholder="0,00"
                              [ngModel]="condition.value"
                              (ngModelChange)="setFilterValue(condition.id, $event)"
                              i18n-aria-label
                              aria-label="Wert"
                              class="h-6 w-16 rounded border-0 bg-transparent px-1 text-xs text-gray-900 focus:outline-none focus:ring-2 focus:ring-blue-500"
                            />
                          }
                          @case ('status') {
                            <select
                              [ngModel]="condition.value"
                              (ngModelChange)="setFilterStatus(condition.id, $event)"
                              i18n-aria-label
                              aria-label="Wert"
                              class="h-6 rounded border-0 bg-transparent px-1 text-xs text-gray-900 focus:outline-none focus:ring-2 focus:ring-blue-500"
                            >
                              @for (status of statusOptions; track status.value) {
                                <option [value]="status.value">{{ status.label }}</option>
                              }
                            </select>
                          }
                          @default {
                            <input
                              type="text"
                              [placeholder]="valueTypeOf(condition.field) === 'account' ? accountValuePlaceholder : ''"
                              [ngModel]="condition.value"
                              (ngModelChange)="setFilterValue(condition.id, $event)"
                              i18n-aria-label
                              aria-label="Wert"
                              class="h-6 w-32 rounded border-0 bg-transparent px-1 text-xs text-gray-900 focus:outline-none focus:ring-2 focus:ring-blue-500"
                            />
                          }
                        }
                        <button
                          type="button"
                          (click)="removeFilter(condition.id)"
                          i18n-title
                          title="Filter entfernen"
                          class="flex h-4 w-4 items-center justify-center rounded text-gray-500 hover:bg-gray-200 hover:text-gray-700 focus:outline-none focus:ring-2 focus:ring-blue-500 dark:text-gray-400 dark:hover:bg-gray-600 dark:hover:text-gray-100"
                        >
                          <svg xmlns="http://www.w3.org/2000/svg" class="h-2.5 w-2.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2">
                            <path stroke-linecap="round" stroke-linejoin="round" d="M6 18L18 6M6 6l12 12" />
                          </svg>
                        </button>
                      </div>
                    }
                  </div>
                }

                @if (orderFields().length > 0) {
                  <div
                    role="group"
                    i18n-aria-label
                    aria-label="Aktive Sortierung"
                    class="flex flex-wrap items-center gap-1.5"
                    cdkDropList
                    cdkDropListOrientation="mixed"
                    (cdkDropListDropped)="dropOrderField($event)"
                  >
                    @for (orderField of orderFields(); track orderField.id) {
                      <div
                        class="flex items-center gap-0.5 rounded bg-gray-100 px-0.5 text-xs text-gray-900"
                        cdkDrag
                        cdkDragPreviewClass="journal-chip-drag-preview"
                      >
                        <button
                          type="button"
                          cdkDragHandle
                          i18n-aria-label
                          aria-label="Zum Ändern der Reihenfolge ziehen"
                          class="flex h-5 w-4 cursor-grab items-center justify-center rounded text-gray-400 hover:text-gray-600 focus:outline-none focus:ring-2 focus:ring-blue-500 active:cursor-grabbing dark:text-gray-500 dark:hover:text-gray-300"
                        >
                          <svg viewBox="0 0 20 20" fill="currentColor" class="h-2.5 w-2.5" aria-hidden="true">
                            <circle cx="7" cy="5" r="1.5" />
                            <circle cx="13" cy="5" r="1.5" />
                            <circle cx="7" cy="10" r="1.5" />
                            <circle cx="13" cy="10" r="1.5" />
                            <circle cx="7" cy="15" r="1.5" />
                            <circle cx="13" cy="15" r="1.5" />
                          </svg>
                        </button>
                        <select
                          [ngModel]="orderField.field"
                          (ngModelChange)="setOrderField(orderField.id, $event)"
                          i18n-aria-label
                          aria-label="Feld"
                          class="h-6 rounded border-0 bg-transparent px-1 text-xs text-gray-900 focus:outline-none focus:ring-2 focus:ring-blue-500"
                        >
                          @for (option of sortFields; track option.value) {
                            <option [value]="option.value" [disabled]="isSortedBy(option.value, orderField.id)">{{ option.label }}</option>
                          }
                        </select>
                        <select
                          [ngModel]="orderField.direction"
                          (ngModelChange)="setOrderDirection(orderField.id, $event)"
                          i18n-aria-label
                          aria-label="Reihenfolge"
                          class="h-6 rounded border-0 bg-transparent px-1 text-xs text-gray-900 focus:outline-none focus:ring-2 focus:ring-blue-500"
                        >
                          <option i18n value="asc">Aufsteigend</option>
                          <option i18n value="desc">Absteigend</option>
                        </select>
                        <button
                          type="button"
                          (click)="removeOrderField(orderField.id)"
                          i18n-title
                          title="Sortierung entfernen"
                          class="flex h-4 w-4 items-center justify-center rounded text-gray-500 hover:bg-gray-200 hover:text-gray-700 focus:outline-none focus:ring-2 focus:ring-blue-500 dark:text-gray-400 dark:hover:bg-gray-600 dark:hover:text-gray-100"
                        >
                          <svg xmlns="http://www.w3.org/2000/svg" class="h-2.5 w-2.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2">
                            <path stroke-linecap="round" stroke-linejoin="round" d="M6 18L18 6M6 6l12 12" />
                          </svg>
                        </button>
                      </div>
                    }
                  </div>
                }
              </div>

              <!-- New filters and order fields are appended to the lists above. -->
              <div
                class="flex flex-wrap items-end gap-x-6 gap-y-2"
                [class.border-t]="hasQuery()"
                [class.border-gray-200]="hasQuery()"
                [class.pt-2]="hasQuery()"
              >
                <div role="group" i18n-aria-label aria-label="Filter hinzufügen">
                  <div class="mb-0.5 block text-[10px] font-medium text-gray-700">
                    <ng-container i18n>Filter</ng-container>
                  </div>
                  <div class="flex flex-wrap items-center gap-1.5">
                    <select
                      [(ngModel)]="draftLogic"
                      i18n-aria-label
                      aria-label="Verknüpfung mit den vorherigen Filtern"
                      class="h-6 rounded border border-gray-300 bg-white px-1.5 text-xs font-medium text-gray-700 focus:outline-none focus:ring-2 focus:ring-blue-500"
                    >
                      <option i18n value="and">UND</option>
                      <option i18n value="or">ODER</option>
                    </select>
                    <select
                      [(ngModel)]="draftField"
                      (ngModelChange)="onDraftFieldChange()"
                      i18n-aria-label
                      aria-label="Feld"
                      class="h-6 rounded border border-gray-300 bg-white px-1.5 text-xs text-gray-900 focus:outline-none focus:ring-2 focus:ring-blue-500"
                    >
                      @for (field of filterFields; track field.id) {
                        <option [value]="field.id">{{ field.label }}</option>
                      }
                    </select>
                    <select
                      [(ngModel)]="draftComparator"
                      i18n-aria-label
                      aria-label="Vergleich"
                      class="h-6 rounded border border-gray-300 bg-white px-1.5 text-xs text-gray-900 focus:outline-none focus:ring-2 focus:ring-blue-500"
                    >
                      @for (comparator of comparatorsOf(draftField()); track comparator) {
                        <option [value]="comparator">{{ comparatorLabel(comparator) }}</option>
                      }
                    </select>
                    @switch (valueTypeOf(draftField())) {
                      @case ('date') {
                        <input
                          type="date"
                          [(ngModel)]="draftValue"
                          i18n-aria-label
                          aria-label="Wert"
                          class="h-6 w-28 rounded border border-gray-300 bg-white px-1.5 text-xs text-gray-900 focus:outline-none focus:ring-2 focus:ring-blue-500"
                        />
                      }
                      @case ('number') {
                        <input
                          type="text"
                          inputmode="decimal"
                          placeholder="0,00"
                          [(ngModel)]="draftValue"
                          i18n-aria-label
                          aria-label="Wert"
                          class="h-6 w-16 rounded border border-gray-300 bg-white px-1.5 text-xs text-gray-900 focus:outline-none focus:ring-2 focus:ring-blue-500"
                        />
                      }
                      @case ('status') {
                        <select
                          [(ngModel)]="draftValue"
                          i18n-aria-label
                          aria-label="Wert"
                          class="h-6 rounded border border-gray-300 bg-white px-1.5 text-xs text-gray-900 focus:outline-none focus:ring-2 focus:ring-blue-500"
                        >
                          @for (status of statusOptions; track status.value) {
                            <option [value]="status.value">{{ status.label }}</option>
                          }
                        </select>
                      }
                      @default {
                        <input
                          type="text"
                          [placeholder]="valueTypeOf(draftField()) === 'account' ? accountValuePlaceholder : ''"
                          [(ngModel)]="draftValue"
                          i18n-aria-label
                          aria-label="Wert"
                          class="h-6 w-32 rounded border border-gray-300 bg-white px-1.5 text-xs text-gray-900 focus:outline-none focus:ring-2 focus:ring-blue-500"
                        />
                      }
                    }
                    <button
                      type="button"
                      (click)="addFilter()"
                      [disabled]="!canAddFilter()"
                      i18n-title
                      title="Filter hinzufügen"
                      class="flex h-6 w-6 items-center justify-center rounded border border-gray-300 bg-white text-gray-700 hover:bg-gray-100 focus:outline-none focus:ring-2 focus:ring-blue-500 disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      <svg xmlns="http://www.w3.org/2000/svg" class="h-3 w-3" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2">
                        <path stroke-linecap="round" stroke-linejoin="round" d="M12 4v16m8-8H4" />
                      </svg>
                    </button>
                  </div>
                </div>

                <div role="group" i18n-aria-label aria-label="Sortierung hinzufügen">
                  <div class="mb-0.5 block text-[10px] font-medium text-gray-700">
                    <ng-container i18n>Sortierung</ng-container>
                  </div>
                  <div class="flex flex-wrap items-center gap-1.5">
                    <select
                      [(ngModel)]="draftSortField"
                      i18n-aria-label
                      aria-label="Feld"
                      class="h-6 rounded border border-gray-300 bg-white px-1.5 text-xs text-gray-900 focus:outline-none focus:ring-2 focus:ring-blue-500"
                    >
                      @for (option of sortFields; track option.value) {
                        <option [value]="option.value" [disabled]="isSortedBy(option.value)">{{ option.label }}</option>
                      }
                    </select>
                    <select
                      [(ngModel)]="draftSortDirection"
                      i18n-aria-label
                      aria-label="Reihenfolge"
                      class="h-6 rounded border border-gray-300 bg-white px-1.5 text-xs text-gray-900 focus:outline-none focus:ring-2 focus:ring-blue-500"
                    >
                      <option i18n value="asc">Aufsteigend</option>
                      <option i18n value="desc">Absteigend</option>
                    </select>
                    <button
                      type="button"
                      (click)="addOrderField()"
                      [disabled]="!canAddOrderField()"
                      i18n-title
                      title="Sortierung hinzufügen"
                      class="flex h-6 w-6 items-center justify-center rounded border border-gray-300 bg-white text-gray-700 hover:bg-gray-100 focus:outline-none focus:ring-2 focus:ring-blue-500 disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      <svg xmlns="http://www.w3.org/2000/svg" class="h-3 w-3" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2">
                        <path stroke-linecap="round" stroke-linejoin="round" d="M12 4v16m8-8H4" />
                      </svg>
                    </button>
                  </div>
                </div>

                @if (hasQuery()) {
                  <button
                    type="button"
                    i18n-title
                    title="Filter und Sortierung zurücksetzen"
                    (click)="resetQuery()"
                    class="ml-auto mb-0.5 text-xs text-gray-500 hover:text-gray-700 flex items-center gap-1"
                  >
                    <svg xmlns="http://www.w3.org/2000/svg" class="h-3.5 w-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2">
                      <path stroke-linecap="round" stroke-linejoin="round" d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" />
                    </svg>
                    <ng-container i18n>Zurücksetzen</ng-container>
                  </button>
                }
              </div>
            </div>

            <div class="relative">
              @if (loading()) {
                <div class="absolute inset-0 z-10 bg-white/70 rounded-lg flex items-start justify-center pt-10">
                  <svg class="animate-spin h-6 w-6 text-gray-400" xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24">
                    <circle class="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" stroke-width="4" />
                    <path class="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z" />
                  </svg>
                </div>
              }

              @if (!loading() && entries().length === 0) {
                <app-empty-state
                  i18n-title title="Keine Buchungen gefunden"
                  [description]="hasActiveFilters() ? filterActiveDescription : filterInactiveDescription"
                >
                  @if (hasActiveFilters()) {
                    <app-button variant="secondary" (clicked)="resetQuery()">
                      <ng-container i18n>Filter zurücksetzen</ng-container>
                    </app-button>
                  } @else {
                    @if (Permissions.JOURNAL_IMPORT | hasPermission) {
                      <a
                        [routerLink]="['/organizations', orgId, 'journal', 'import']"
                        class="px-2 py-1 text-xs font-medium text-white bg-blue-600 rounded-lg hover:opacity-90"
                      >
                        <ng-container i18n>Buchungen importieren</ng-container>
                      </a>
                    }
                  }
                </app-empty-state>
              } @else {
              <div class="bg-white rounded-lg border border-gray-200 overflow-hidden" [class.opacity-50]="loading()">
                <div class="overflow-x-auto">
                  <table class="w-full table-fixed divide-y divide-gray-200 border-b-0">
                    <thead class="bg-gray-50">
                      <tr>
                        <th
                          scope="col"
                          class="px-3 py-1 text-[10px] font-semibold uppercase tracking-wider text-left text-gray-500 w-[90px]"
                        >
                          <ng-container i18n>Belegdatum</ng-container>
                        </th>
                        <th
                          scope="col"
                          class="px-3 py-1 text-[10px] font-semibold uppercase tracking-wider text-left text-gray-500 w-[100px]"
                        >
                          <ng-container i18n>Belegnr.</ng-container>
                        </th>
                        <th
                          scope="col"
                          class="px-3 py-1 text-[10px] font-semibold uppercase tracking-wider text-left text-gray-500 w-[56px]"
                        >
                          <ng-container i18n>Soll</ng-container>
                        </th>
                        <th
                          scope="col"
                          class="px-3 py-1 text-[10px] font-semibold uppercase tracking-wider text-left text-gray-500 w-[56px]"
                        >
                          <ng-container i18n>Haben</ng-container>
                        </th>
                        <th
                          scope="col"
                          class="px-3 py-1 text-[10px] font-semibold uppercase tracking-wider text-right text-gray-500 w-[100px]"
                        >
                          <ng-container i18n>Betrag</ng-container>
                        </th>
                        <th
                          scope="col"
                          class="px-3 py-1 text-[10px] font-semibold uppercase tracking-wider text-left text-gray-500 w-[300px]"
                        >
                          <ng-container i18n>Beschreibung</ng-container>
                        </th>
                        <th
                          scope="col"
                          class="px-3 py-1 text-[10px] font-semibold uppercase tracking-wider text-left text-gray-500"
                        >
                          <ng-container i18n>Haushaltskonten</ng-container>
                        </th>
                        <th
                          scope="col"
                          class="px-3 py-1 text-[10px] font-semibold uppercase tracking-wider text-left text-gray-500 whitespace-nowrap w-[130px]"
                        >
                          <ng-container i18n>Status</ng-container>
                        </th>
                        <th scope="col" class="px-3 py-1 text-right whitespace-nowrap w-[90px]">
                          <span class="sr-only">Actions</span>
                        </th>
                      </tr>
                    </thead>
                    <tbody class="bg-white">
                      @for (entry of entries(); track trackById(entry)) {
                        <tr class="border-b border-gray-200 last:border-b-0 hover:bg-gray-50 transition-colors">
                          <td class="px-3 py-1 text-xs text-gray-900">{{ formatDate(entry.documentDate) }}</td>
                          <td class="px-3 py-1 text-xs text-gray-900 truncate" [title]="entry.reference">{{ entry.reference }}</td>
                          <td class="px-3 py-1 text-xs text-gray-900">
                            <span [title]="entry.debitAccountName">{{ entry.debitAccountCode }}</span>
                          </td>
                          <td class="px-3 py-1 text-xs text-gray-900">
                            <span [title]="entry.creditAccountName">{{ entry.creditAccountCode }}</span>
                          </td>
                          <td class="px-3 py-1 text-xs text-right text-gray-900">{{ formatAmount(entry.amount) }}</td>
                          <td class="px-3 py-1 text-xs text-gray-900">
                            <div class="w-full truncate" [title]="entry.description">
                              {{ entry.description }}
                            </div>
                          </td>
                          <td class="px-3 py-1 text-xs text-gray-900">
                            @if (entry.accountAssignments.length > 0) {
                              <ul class="space-y-0.5">
                                @for (assignment of entry.accountAssignments; track $index) {
                                  <li class="flex items-center justify-between gap-2">
                                    <span
                                      class="truncate"
                                      [title]="assignment.accountFullCode + ' - ' + assignment.accountName"
                                    >{{ assignment.accountFullCode }} - {{ assignment.accountName }}</span>
                                    <span class="text-gray-500">{{ formatAmount(assignment.value) }}</span>
                                  </li>
                                }
                              </ul>
                            } @else {
                              <p i18n class="text-[11px] text-gray-400 italic">
                                Keine Zuordnung.
                              </p>
                            }
                          </td>
                          <td class="px-3 py-1 text-xs text-gray-900 whitespace-nowrap">
                            <app-status-badge
                              size="sm"
                              [variant]="statusVariant(entry.assignmentStatus)"
                            >
                              {{ statusLabel(entry.assignmentStatus) }}
                            </app-status-badge>
                          </td>
                          <td class="px-3 py-1 text-right text-xs whitespace-nowrap">
                            <button
                              type="button"
                              (click)="openTransaction(entry.id)"
                              class="text-xs text-blue-600 hover:underline"
                            >
                              <ng-container i18n>Bearbeiten</ng-container>
                            </button>
                          </td>
                        </tr>
                      }
                    </tbody>
                  </table>
                </div>
              </div>

              <div class="flex items-center justify-between">
                <p i18n class="text-xs text-gray-500 mt-2 ml-3">
                  Geladen {{ entries().length }} von {{ total() }} Einträgen
                </p>
                @if (hasMore()) {
                  <app-button
                    variant="secondary"
                    [loading]="loadingMore()"
                    [disabled]="loadingMore()"
                    (clicked)="loadMore()"
                  >
                    <ng-container i18n>Mehr laden</ng-container>
                  </app-button>
                }
              </div>

              @if (hasMore()) {
                <div #loadMoreSentinel class="h-1"></div>
              }
              }
            </div>
          </div>
      </div>
    </app-page-content-layout>

  `,
})
export class JournalListComponent {
  private readonly route = inject(ActivatedRoute);
  private readonly queryService = inject(JournalListQueryService);
  private readonly notifications = inject(NotificationService);
  private readonly dialog = inject(Dialog);
  /** The component's environment injector, so the dialog can resolve the route-provided data service. */
  private readonly injector = inject(Injector);

  /** Reloads triggered by clicks and selects, which replace each other right away. */
  private readonly reloadNow$ = new Subject<void>();
  /** Reloads triggered by typing, which wait for the value to settle. */
  private readonly reloadAfterTyping$ = new Subject<void>();
  private readonly loadMoreSentinel = viewChild<ElementRef<HTMLElement>>('loadMoreSentinel');

  /** Responses of a request started before the current one are dropped. */
  private requestGeneration = 0;
  /** The query whose first page is being loaded, to skip reloading for the same one twice. */
  private loadingKey: string | null = null;
  private idSequence = 0;

  orgId = '';

  readonly loading = signal(true);
  readonly loadingMore = signal(false);
  readonly entries = signal<JournalEntry[]>([]);
  readonly total = signal(0);
  readonly nextPageToken = signal<string | undefined>(undefined);
  readonly currentPage = signal(0);
  readonly pageSize = 100;
  readonly hasMore = computed(() => this.nextPageToken() !== undefined);
  readonly Permissions = Permissions;

  readonly breadcrumbs: BreadcrumbItem[] = [{ label: $localize`Journal` }];

  readonly filterActiveDescription = $localize`Passen Sie die Filter an oder setzen Sie sie zurück.`;
  readonly filterInactiveDescription = $localize`Importieren Sie Buchungen, um das Journal zu füllen.`;

  /** Filter conditions, evaluated from the first to the last. */
  readonly filters = signal<JournalFilterCondition[]>([]);
  /** Sort fields; an earlier one takes precedence over a later one. */
  readonly orderFields = signal<JournalOrderField[]>([]);

  private readonly filterFieldLabels: Record<JournalFilterField, string> = {
    document_date: $localize`Belegdatum`,
    booked_at: $localize`Buchungsdatum`,
    amount: $localize`Betrag`,
    description: $localize`Buchungstext`,
    reference: $localize`Referenz`,
    debit_account: $localize`Soll-Konto`,
    credit_account: $localize`Haben-Konto`,
    assignment_status: $localize`Zuordnungsstatus`,
  };

  /** Filter fields offered in the dropdowns. */
  readonly filterFields: (JournalFilterFieldDef & { label: string })[] = JOURNAL_FILTER_FIELDS.map(
    (field) => ({ ...field, label: this.filterFieldLabels[field.id] }),
  );

  private readonly comparatorLabels: Record<JournalComparator, string> = {
    eq: '=',
    ne: '≠',
    lt: '<',
    lte: '≤',
    gt: '>',
    gte: '≥',
    contains: $localize`enthält`,
  };

  /** Statuses with the labels the Status column shows, so that chips stay compact. */
  readonly statusOptions: { value: JournalAssignmentStatus; label: string }[] = (
    ['ignored', 'assigned', 'partial', 'open'] as const
  ).map((value) => ({ value, label: this.statusLabel(value) }));

  readonly accountValuePlaceholder = $localize`Kontonummer`;
  readonly incompleteConditionHint = $localize`Ohne Wert wird der Filter nicht angewendet.`;

  /** Sort fields offered in the dropdowns; all supported by the API's order_by. */
  readonly sortFields: { value: JournalSortField; label: string }[] = [
    { value: 'document_date', label: $localize`Belegdatum` },
    { value: 'booked_at', label: $localize`Buchungsdatum` },
    { value: 'amount', label: $localize`Betrag` },
    { value: 'description', label: $localize`Buchungstext` },
    { value: 'reference', label: $localize`Referenz` },
    { value: 'create_time', label: $localize`Erstellt am` },
  ];

  /** The condition the "Filter" controls compose, which becomes a chip once it is added. */
  readonly draftLogic = signal<JournalLogic>('and');
  readonly draftField = signal<JournalFilterField>(this.filterFields[0].id);
  readonly draftComparator = signal<JournalComparator>(this.filterFields[0].comparators[0]);
  readonly draftValue = signal('');
  readonly canAddFilter = computed(() =>
    isJournalConditionComplete({
      id: '',
      logic: this.draftLogic(),
      field: this.draftField(),
      comparator: this.draftComparator(),
      value: this.draftValue(),
    }),
  );

  /** The order field the "Sortierung" controls compose; every field sorts at most once. */
  readonly draftSortField = signal<JournalSortField>(this.sortFields[0].value);
  readonly draftSortDirection = signal<JournalSortDirection>('asc');
  readonly canAddOrderField = computed(() => !this.isSortedBy(this.draftSortField()));

  constructor() {
    // Typed values reload once typing settles; everything else reloads right away.
    merge(this.reloadNow$, this.reloadAfterTyping$.pipe(debounceTime(500)))
      .pipe(takeUntilDestroyed())
      .subscribe(() => this.reload());

    effect((onCleanup) => {
      const sentinel = this.loadMoreSentinel()?.nativeElement;
      if (!sentinel) {
        return;
      }

      const observer = new IntersectionObserver(
        (entries) => {
          if (entries[0]?.isIntersecting) {
            this.loadMore();
          }
        },
        { rootMargin: '200px' },
      );
      observer.observe(sentinel);

      onCleanup(() => observer.disconnect());
    });

    merge(...this.route.pathFromRoot.map(r => r.params)).pipe(
      map(params => params['orgId'] as string | undefined),
      filter((id): id is string => !!id),
      distinctUntilChanged(),
      takeUntilDestroyed(),
    ).subscribe(id => {
      this.orgId = id;
      this.entries.set([]);
      this.total.set(0);
      this.reload();
    });
  }

  isComplete(condition: JournalFilterCondition): boolean {
    return isJournalConditionComplete(condition);
  }

  valueTypeOf(field: JournalFilterField): JournalFilterValueType {
    return journalFilterField(field).valueType;
  }

  comparatorsOf(field: JournalFilterField): readonly JournalComparator[] {
    return journalFilterField(field).comparators;
  }

  comparatorLabel(comparator: JournalComparator): string {
    return this.comparatorLabels[comparator];
  }

  setFilterLogic(id: string, logic: JournalLogic): void {
    this.updateFilter(id, () => ({ logic }));
  }

  setFilterField(id: string, field: JournalFilterField): void {
    this.updateFilter(id, (condition) => {
      const comparators = this.comparatorsOf(field);
      return {
        field,
        comparator: comparators.includes(condition.comparator)
          ? condition.comparator
          : comparators[0],
        // The value meant something else for the old field.
        value: this.initialValueOf(field),
      };
    });
  }

  setFilterComparator(id: string, comparator: JournalComparator): void {
    this.updateFilter(id, () => ({ comparator }));
  }

  setFilterValue(id: string, value: string): void {
    this.updateFilter(id, () => ({ value }), false);
  }

  setFilterStatus(id: string, value: string): void {
    this.updateFilter(id, () => ({ value }));
  }

  removeFilter(id: string): void {
    this.filters.update((list) => list.filter((condition) => condition.id !== id));
    this.scheduleReload(true);
  }

  /** Keeps the draft's comparator and value valid for the field that was just picked. */
  onDraftFieldChange(): void {
    const comparators = this.comparatorsOf(this.draftField());
    if (!comparators.includes(this.draftComparator())) {
      this.draftComparator.set(comparators[0]);
    }
    this.draftValue.set(this.initialValueOf(this.draftField()));
  }

  addFilter(): void {
    if (!this.canAddFilter()) {
      return;
    }
    this.filters.update((list) => [
      ...list,
      {
        id: this.createId(),
        logic: this.draftLogic(),
        field: this.draftField(),
        comparator: this.draftComparator(),
        value: this.draftValue(),
      },
    ]);
    // Field and comparator stay, so that another condition on them (the end of
    // a range, say) only needs a value.
    this.draftValue.set(this.initialValueOf(this.draftField()));
    this.scheduleReload(true);
  }

  isSortedBy(field: JournalSortField, exceptId?: string): boolean {
    return this.orderFields().some(
      (orderField) => orderField.field === field && orderField.id !== exceptId,
    );
  }

  addOrderField(): void {
    const field = this.draftSortField();
    if (this.isSortedBy(field)) {
      return;
    }
    this.orderFields.update((list) => [
      ...list,
      { id: this.createId(), field, direction: this.draftSortDirection() },
    ]);
    const nextField = this.sortFields.find((option) => !this.isSortedBy(option.value))?.value;
    if (nextField) {
      this.draftSortField.set(nextField);
    }
    this.scheduleReload(true);
  }

  setOrderField(id: string, field: JournalSortField): void {
    this.updateOrderField(id, () => ({ field }));
  }

  setOrderDirection(id: string, direction: JournalSortDirection): void {
    this.updateOrderField(id, () => ({ direction }));
  }

  /** Drop callback of the drag-and-drop list of order fields. */
  dropOrderField(event: CdkDragDrop<JournalOrderField[]>): void {
    const reordered = [...this.orderFields()];
    if (
      event.previousIndex === event.currentIndex ||
      event.currentIndex < 0 ||
      event.currentIndex >= reordered.length
    ) {
      return;
    }
    moveItemInArray(reordered, event.previousIndex, event.currentIndex);
    this.orderFields.set(reordered);
    this.scheduleReload(true);
  }

  removeOrderField(id: string): void {
    this.orderFields.update((list) => list.filter((orderField) => orderField.id !== id));
    this.scheduleReload(true);
  }

  resetQuery(): void {
    this.filters.set([]);
    this.orderFields.set([]);
    this.scheduleReload(true);
  }

  hasQuery(): boolean {
    return this.filters().length > 0 || this.orderFields().length > 0;
  }

  hasActiveFilters(): boolean {
    return this.filters().some(isJournalConditionComplete);
  }

  /**
   * Opens the transaction detail dialog for one row and returns its ref.
   */
  openTransaction(
    transactionId: string,
  ): DialogRef<TransactionDetailDialogOutput, TransactionDetailDialogComponent> {
    const dialogRef = this.dialog.open<
      TransactionDetailDialogOutput,
      TransactionDetailDialogInput,
      TransactionDetailDialogComponent
    >(
      TransactionDetailDialogComponent,
      {
        // Backdrop clicks and Escape go through the dialog's close(), which
        // reports whether anything was saved.
        disableClose: true,
        backdropClass: 'cdk-overlay-dark-backdrop',
        width: '640px',
        data: { organizationId: this.orgId, transactionId },
        injector: this.injector,
      },
    );

    dialogRef.closed.subscribe((result) => {
      // Assignments and the reservation change the rows' status column, so reload once.
      if (result?.saved) {
        this.scheduleReload(true);
      }
    });

    return dialogRef;
  }

  loadMore(): void {
    if (!this.hasMore() || this.loadingMore()) {
      return;
    }

    this.loadingMore.set(true);
    this.fetchEntries(this.currentPage() + 1, true);
  }

  /** The value a condition on the field starts with: statuses have no empty option. */
  private initialValueOf(field: JournalFilterField): string {
    return this.valueTypeOf(field) === 'status' ? this.statusOptions[0].value : '';
  }

  /** Applies `changes` to a filter condition and reloads. */
  private updateFilter(
    id: string,
    changes: (condition: JournalFilterCondition) => Partial<JournalFilterCondition>,
    now = true,
  ): void {
    this.filters.update((list) =>
      list.map((condition) =>
        condition.id === id ? { ...condition, ...changes(condition) } : condition,
      ),
    );
    this.scheduleReload(now);
  }

  private updateOrderField(
    id: string,
    changes: (orderField: JournalOrderField) => Partial<JournalOrderField>,
  ): void {
    this.orderFields.update((list) =>
      list.map((orderField) =>
        orderField.id === id ? { ...orderField, ...changes(orderField) } : orderField,
      ),
    );
    this.scheduleReload(true);
  }

  /** Reloads right away, or after a pause so that typing a value does not request per keystroke. */
  private scheduleReload(now: boolean): void {
    (now ? this.reloadNow$ : this.reloadAfterTyping$).next();
  }

  /** Loads the first page for the current query. */
  private reload(): void {
    const query = this.buildQuery();
    const key = `${this.orgId}\n${journalQueryKey(query)}`;
    // A reload that waited for typing to settle can come after a click already loaded the same query.
    if (key === this.loadingKey) {
      return;
    }
    this.loadingKey = key;

    // Whatever is still on its way for the previous query must not end up in the new pages.
    const generation = ++this.requestGeneration;
    this.loadingMore.set(false);
    this.currentPage.set(0);
    this.nextPageToken.set(undefined);
    this.fetchEntries(0, false, generation);
  }

  private fetchEntries(page: number, append: boolean, generation = this.requestGeneration): void {
    if (!append) {
      this.loading.set(true);
    }

    this.queryService.fetchPage(this.orgId, page, this.pageSize, this.buildQuery()).subscribe({
      next: (result) => {
        if (generation !== this.requestGeneration) {
          return;
        }

        if (append) {
          this.entries.update((existing) => [...existing, ...result.entries]);
          this.loadingMore.set(false);
        } else {
          this.entries.set(result.entries);
          this.loading.set(false);
          this.loadingKey = null;
        }

        this.currentPage.set(page);
        this.total.set(result.total);
        this.nextPageToken.set(result.nextPageToken);
      },
      error: () => {
        if (generation !== this.requestGeneration) {
          return;
        }

        if (append) {
          this.loadingMore.set(false);
        } else {
          this.loading.set(false);
          this.loadingKey = null;
        }
        this.notifications.error($localize`Fehler beim Laden der Buchungen`);
      },
    });
  }

  private buildQuery(): JournalQuery {
    return { filters: this.filters(), orderBy: this.orderFields() };
  }

  private createId(): string {
    return String(++this.idSequence);
  }

  trackById = (entry: JournalEntry) => entry.id;

  formatDate(date: Date): string {
    return formatDateShort(date);
  }

  statusLabel(status: JournalAssignmentStatus): string {
    if (status === 'assigned') {
      return $localize`Vollst. zugeordnet`;
    }

    if (status === 'partial') {
      return $localize`Teilw. zugeordnet`;
    }

    if (status === 'ignored') {
      return $localize`Ignoriert`;
    }

    return $localize`Offen`;
  }

  statusVariant(status: JournalAssignmentStatus): 'success' | 'warning' | 'neutral' {
    if (status === 'assigned') {
      return 'success';
    }

    if (status === 'partial') {
      return 'warning';
    }

    return 'neutral';
  }

  formatAmount(value: string): string {
    const num = parseFloat(value);
    return new Intl.NumberFormat('de-DE', {
      style: 'currency',
      currency: 'EUR',
    }).format(num);
  }
}
