import { ComponentFixture, TestBed } from '@angular/core/testing';
import { ActivatedRoute } from '@angular/router';
import { CdkDragDrop } from '@angular/cdk/drag-drop';
import { Observable, Subject, of } from 'rxjs';

import { JournalListComponent } from './journal-list.component';
import { JournalEntry, JournalListDataService } from './journal-list.data-service';
import { JournalListQueryService } from './journal-list.query-service';
import { TransactionEditDataService } from '../../transactions/transaction-edit/transaction-edit.data-service';
import { TransactionDetailDialogComponent } from '../../transactions/transaction-edit/transaction-detail-dialog.component';
import {
  EMPTY_JOURNAL_QUERY,
  JournalQuery,
  type JournalComparator,
  type JournalFilterField,
  type JournalOrderField,
} from './journal-list.query';

type Page = { entries: JournalEntry[]; total: number; nextPageToken?: string };

/**
 * Answers every request through a subject of its own, so that tests decide
 * when a response arrives and in which order.
 */
class RecordingDataService extends JournalListDataService {
  readonly queries: JournalQuery[] = [];
  private readonly pending: Subject<Page>[] = [];

  listTransactions(
    _organizationId: string,
    _pageSize: number,
    _pageToken: string | undefined,
    query: JournalQuery = EMPTY_JOURNAL_QUERY,
  ): Observable<Page> {
    this.queries.push(query);
    const subject = new Subject<Page>();
    this.pending.push(subject);
    return subject;
  }

  /** Lets the response of the request at `index` arrive. */
  respond(index: number, ...entries: JournalEntry[]): void {
    this.pending[index].next({ entries, total: entries.length });
  }
}

function entry(id: string): JournalEntry {
  return {
    id,
    documentDate: new Date(2025, 0, 1),
    bookedAt: new Date(2025, 0, 2),
    amount: '1.00',
    reference: '',
    debitAccountCode: '',
    debitAccountName: '',
    creditAccountCode: '',
    creditAccountName: '',
    description: '',
    assignmentStatus: 'open',
    accountAssignments: [],
  };
}

describe('JournalListComponent', () => {
  let component: JournalListComponent;
  let fixture: ComponentFixture<JournalListComponent>;
  let data: RecordingDataService;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [JournalListComponent],
      providers: [
        {
          provide: ActivatedRoute,
          useValue: { pathFromRoot: [{ params: of({ orgId: 'org' }) }], snapshot: { data: {} } },
        },
        { provide: JournalListDataService, useClass: RecordingDataService },
        JournalListQueryService,
        {
          provide: TransactionEditDataService,
          useValue: {
            getTransaction: vi.fn(() =>
              of({
                id: 't1',
                documentDate: new Date(2025, 0, 1),
                bookedAt: new Date(2025, 0, 2),
                updatedAt: new Date(2025, 0, 3),
                amount: '10.00',
                debitLedgerAccountId: '',
                debitAccountCode: '',
                debitAccountName: '',
                creditLedgerAccountId: '',
                creditAccountCode: '',
                creditAccountName: '',
                description: '',
                assignedAccountId: null,
                isLedgerClosed: false,
                reservationId: null,
                accountAssignments: [],
              }),
            ),
            listAvailableAccounts: vi.fn(() => of([])),
            listReservations: vi.fn(() => of([{ uid: 'res-9', label: 'R', isDecayed: false }])),
            updateReservation: vi.fn(() => of(undefined)),
            createAssignment: vi.fn(() => of({})),
            updateAssignment: vi.fn(() => of({})),
            deleteAssignment: vi.fn(() => of(undefined)),
          },
        },
      ],
    }).compileComponents();

    fixture = TestBed.createComponent(JournalListComponent);
    component = fixture.componentInstance;
    data = TestBed.inject(JournalListDataService) as RecordingDataService;
    await fixture.whenStable();
  });

  /** Sets up the "Filter" controls the way picking a field, a comparator and typing a value would. */
  function compose(field: JournalFilterField, value: string, comparator?: JournalComparator): void {
    component.draftField.set(field);
    component.onDraftFieldChange();
    if (comparator) {
      component.draftComparator.set(comparator);
    }
    component.draftValue.set(value);
  }

  /** The buttons on the chips and the add controls, which carry their meaning as a title. */
  function buttons(title: string): HTMLButtonElement[] {
    return Array.from(fixture.nativeElement.querySelectorAll(`button[title="${title}"]`));
  }

  it('starts without filters and order fields', async () => {
    expect(component.filters()).toEqual([]);
    expect(component.orderFields()).toEqual([]);
    expect(data.queries).toEqual([{ filters: [], orderBy: [] }]);

    await fixture.whenStable();
    expect(buttons('Filter entfernen')).toHaveLength(0);
    expect(buttons('Sortierung entfernen')).toHaveLength(0);
    // Nothing is composed yet.
    expect(buttons('Filter hinzufügen')[0].disabled).toBe(true);
    expect(buttons('Sortierung hinzufügen')[0].disabled).toBe(false);
  });

  it('appends the composed filter to the list and reloads', async () => {
    compose('amount', '100', 'gt');

    component.addFilter();

    const condition = component.filters()[0];
    expect(component.filters()).toEqual([
      { id: condition.id, logic: 'and', field: 'amount', comparator: 'gt', value: '100' },
    ]);
    expect(data.queries.at(-1)).toEqual({ filters: component.filters(), orderBy: [] });
    // Field and comparator stay, so that only a value is needed for the next one.
    expect(component.draftField()).toBe('amount');
    expect(component.draftComparator()).toBe('gt');
    expect(component.canAddFilter()).toBe(false);

    compose('amount', '500', 'lt');
    component.addFilter();

    expect(component.filters()[0]).toMatchObject({ field: 'amount', comparator: 'gt', value: '100' });
    expect(component.filters()[1]).toMatchObject({
      logic: 'and',
      field: 'amount',
      comparator: 'lt',
      value: '500',
    });
    expect(component.filters()[1].id).not.toBe(condition.id);

    await fixture.whenStable();
    expect(buttons('Filter entfernen')).toHaveLength(2);
    // Nothing precedes the first filter, so its link is not a choice.
    const links = fixture.nativeElement.querySelectorAll('select[aria-label^="Verknüpfung"]');
    expect(links[1].disabled).toBe(false);
    expect(links[0].disabled).toBe(true);
  });

  it('starts a filter over once its field changes', () => {
    compose('amount', '100', 'gt');
    component.addFilter();
    const id = component.filters()[0].id;

    // "gt" is no comparison for a status, which has no value to type either.
    component.setFilterField(id, 'assignment_status');

    expect(component.filters()[0]).toEqual({
      id,
      logic: 'and',
      field: 'assignment_status',
      comparator: 'eq',
      value: 'ignored',
    });
    expect(data.queries.at(-1)?.filters[0]).toMatchObject({ field: 'assignment_status' });
  });

  it('reloads when a filter is relinked, removed or the query is reset', () => {
    compose('amount', '100', 'gt');
    component.addFilter();
    compose('reference', 'BN');
    component.addFilter();
    const [first, second] = component.filters();
    expect(second).toMatchObject({ field: 'reference', comparator: 'contains', value: 'BN' });

    component.setFilterLogic(second.id, 'or');
    expect(data.queries.at(-1)?.filters.map((filter) => filter.logic)).toEqual(['and', 'or']);

    component.removeFilter(first.id);
    expect(component.filters().map((filter) => filter.id)).toEqual([second.id]);
    expect(data.queries.at(-1)?.filters).toEqual(component.filters());

    component.resetQuery();
    expect(component.filters()).toEqual([]);
    expect(data.queries.at(-1)).toEqual({ filters: [], orderBy: [] });
  });

  it('appends order fields, reorders them by drag and drop and removes them', async () => {
    component.draftSortField.set('amount');
    component.draftSortDirection.set('asc');
    component.addOrderField();
    // Every field sorts at most once, so the draft moves on to a field that is still free.
    expect(component.isSortedBy('amount')).toBe(true);
    expect(component.draftSortField()).toBe('document_date');
    expect(component.canAddOrderField()).toBe(true);

    component.draftSortDirection.set('desc');
    component.addOrderField();

    const [amount, documentDate] = component.orderFields();
    expect(component.orderFields().map((order) => [order.field, order.direction])).toEqual([
      ['amount', 'asc'],
      ['document_date', 'desc'],
    ]);
    expect(data.queries.at(-1)?.orderBy).toEqual(component.orderFields());

    // Dropping the second chip onto the first position swaps them.
    component.dropOrderField({ previousIndex: 1, currentIndex: 0 } as CdkDragDrop<JournalOrderField[]>);
    expect(component.orderFields().map((order) => order.field)).toEqual(['document_date', 'amount']);
    expect(data.queries.at(-1)?.orderBy?.map((order) => order.field)).toEqual([
      'document_date',
      'amount',
    ]);

    await fixture.whenStable();
    expect(buttons('Sortierung entfernen')).toHaveLength(2);

    const requests = data.queries.length;
    // A drop that does not move anything does not reload.
    component.dropOrderField({ previousIndex: 0, currentIndex: 0 } as CdkDragDrop<JournalOrderField[]>);
    expect(component.orderFields().map((order) => order.id)).toEqual([documentDate.id, amount.id]);
    // A field that already sorts is not added a second time.
    component.draftSortField.set('amount');
    expect(component.canAddOrderField()).toBe(false);
    component.addOrderField();
    expect(data.queries).toHaveLength(requests);

    component.removeOrderField(amount.id);
    expect(data.queries.at(-1)?.orderBy).toEqual([documentDate]);
  });

  it('opens the transaction dialog and reloads after it saved', async () => {
    // Answer the initial request first, so the list is idle and accepts another reload.
    data.respond(0, entry('e1'));
    await fixture.whenStable();

    // The row button hands the entry's id to openTransaction.
    const spy = vi.spyOn(component, 'openTransaction');
    const editButton = Array.from(
      fixture.nativeElement.querySelectorAll('tbody button') as NodeListOf<HTMLButtonElement>,
    ).find((button) => button.textContent!.includes('Bearbeiten'));
    expect(editButton).toBeTruthy();
    editButton!.click();
    await fixture.whenStable();
    expect(spy).toHaveBeenCalledWith('e1');
    spy.mockRestore();

    const dialogRef = component.openTransaction('t1');
    const dialog = dialogRef.componentInstance!;
    expect(dialog.transaction()!.id).toBe('t1');

    const requests = data.queries.length;
    // A save inside the dialog followed by closing it reloads the list.
    dialog.onReservationChange('res-9');
    dialog.saveAssignments();
    dialog.close();
    await fixture.whenStable();

    expect(data.queries.length).toBe(requests + 1);
    expect(data.queries.at(-1)).toEqual({ filters: component.filters(), orderBy: component.orderFields() });
  });

  it('drops a response that arrives for a query replaced meanwhile', () => {
    compose('amount', '100', 'gt');
    component.addFilter();

    data.respond(1, entry('new'));
    expect(component.entries().map((e) => e.id)).toEqual(['new']);

    data.respond(0, entry('old'));
    expect(component.entries().map((e) => e.id)).toEqual(['new']);
    expect(component.loading()).toBe(false);
  });

  it('reloads once a typed value settles', () => {
    vi.useFakeTimers();
    try {
      compose('amount', '100', 'gt');
      component.addFilter();
      const id = component.filters()[0].id;
      const requests = data.queries.length;

      component.setFilterValue(id, '2');
      component.setFilterValue(id, '20');
      component.setFilterValue(id, '200');
      expect(data.queries).toHaveLength(requests);

      vi.advanceTimersByTime(500);
      expect(data.queries).toHaveLength(requests + 1);
      expect(data.queries.at(-1)?.filters[0].value).toBe('200');
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not request a query again that is loading already', () => {
    vi.useFakeTimers();
    try {
      compose('amount', '100', 'gt');
      component.addFilter();
      const id = component.filters()[0].id;
      const requests = data.queries.length;

      // Typing schedules a reload; picking a comparator reloads right away.
      component.setFilterValue(id, '200');
      component.setFilterComparator(id, 'lt');
      expect(data.queries).toHaveLength(requests + 1);

      vi.advanceTimersByTime(500);
      expect(data.queries).toHaveLength(requests + 1);
      expect(data.queries.at(-1)?.filters[0]).toMatchObject({ comparator: 'lt', value: '200' });
    } finally {
      vi.useRealTimers();
    }
  });
});
