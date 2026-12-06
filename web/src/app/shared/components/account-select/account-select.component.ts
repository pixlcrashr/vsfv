import {
  Component,
  ChangeDetectionStrategy,
  ElementRef,
  computed,
  effect,
  inject,
  input,
  model,
  signal,
  viewChild,
} from '@angular/core';
import {
  CdkFixedSizeVirtualScroll,
  CdkVirtualForOf,
  CdkVirtualScrollViewport,
} from '@angular/cdk/scrolling';

/** One selectable entry of the account dropdown. */
export interface AccountSelectOption {
  id: string;
  name: string;
  /** Disabled options are rendered grayed-out and cannot be picked. */
  disabled?: boolean;
  /** Group options are not displayed at all: not in the dropdown, not on the trigger. */
  group?: boolean;
  /** Archived options render an "Archiviert" tag. */
  archived?: boolean;
  /** Hierarchy depth, rendered as an indent when the dropdown is hierarchical. */
  depth?: number;
}

const ITEM_HEIGHT = 28;
const VISIBLE_ITEM_COUNT = 8;

/**
 * Generalized searchable account dropdown: a trigger showing the selected
 * account, and a virtualized dropdown with a search field, keyboard
 * navigation (arrow keys, Enter, Escape), click-outside close, and a
 * drop-up when there is not enough space below the trigger.
 *
 * Selection is exposed as a two-way bindable `value` model holding the
 * selected option's id ('' when nothing is selected).
 */
@Component({
  selector: 'app-account-select',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [CdkVirtualScrollViewport, CdkFixedSizeVirtualScroll, CdkVirtualForOf],
  host: {
    class: 'relative block',
    '(document:click)': 'onDocumentClick($event)',
    '(document:keydown.escape)': 'close()',
  },
  template: `
    <button
      type="button"
      class="w-full px-1.5 py-1 text-xs text-left border border-gray-300 rounded bg-white text-gray-900 focus:outline-none focus:ring-1 focus:ring-blue-500 flex items-center justify-between gap-1"
      [class.border-red-300]="invalid()"
      [class.opacity-50]="disabled()"
      [disabled]="disabled()"
      (click)="toggle()"
    >
      <span class="truncate" [class.text-gray-400]="!selected()">
        @if (hierarchical() && optionDepth(selected()) > 0) {
          <span class="mr-0.5 text-gray-400" aria-hidden="true">└─</span>
        }
        {{ selected()?.name ?? placeholder() }}
        @if (selected()?.archived) {
          <span class="ml-1 inline-block rounded bg-yellow-100 px-1 text-[10px] text-yellow-800" i18n>Archiviert</span>
        }
      </span>
      <svg class="shrink-0 h-3 w-3 text-gray-400" xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" stroke-width="2" stroke="currentColor">
        <path stroke-linecap="round" stroke-linejoin="round" [attr.d]="open() ? 'M18 15l-6-6-6 6' : 'M6 9l6 6 6-6'" />
      </svg>
    </button>

    @if (open()) {
      <div
        class="absolute z-30 w-full rounded border border-gray-200 bg-white shadow-lg"
        [class.bottom-full]="dropUp()"
        [class.mb-1]="dropUp()"
        [class.top-full]="!dropUp()"
        [class.mt-1]="!dropUp()"
      >
        <div class="border-b border-gray-100 p-1">
          <input
            #searchInput
            type="text"
            autocomplete="off"
            class="w-full px-1.5 py-1 text-xs border border-gray-300 rounded bg-white text-gray-900 focus:outline-none focus:ring-1 focus:ring-blue-500"
            i18n-placeholder
            placeholder="Suchen..."
            [value]="search()"
            (input)="onSearchInput($event)"
            (keydown)="onSearchKeydown($event)"
          />
        </div>
        @if (filtered().length > 0) {
          <cdk-virtual-scroll-viewport
            [itemSize]="itemHeight"
            [style.height.px]="viewportHeight()"
            class="w-full"
          >
            <button
              type="button"
              *cdkVirtualFor="let option of filtered(); let i = index"
              class="w-full px-2 text-xs text-left flex items-center justify-between gap-1 hover:bg-gray-100"
              [style.height.px]="itemHeight"
              [class.bg-blue-50]="i === highlightedIndex()"
              [class.text-gray-300]="option.disabled"
              [class.cursor-not-allowed]="option.disabled"
              (mousedown)="$event.preventDefault()"
              (click)="select(option)"
            >
              <span
                class="truncate"
                [style.padding-left.px]="hierarchical() ? optionDepth(option) * 20 : 0"
              >
                @if (hierarchical() && optionDepth(option) > 0) {
                  <span class="mr-0.5 text-gray-400" aria-hidden="true">└─</span>
                }
                {{ option.name }}
              </span>
              @if (option.archived) {
                <span class="shrink-0 inline-block rounded bg-yellow-100 px-1 text-[10px] text-yellow-800" i18n>Archiviert</span>
              }
            </button>
          </cdk-virtual-scroll-viewport>
        } @else {
          <div class="px-2 py-1.5 text-xs text-gray-400" i18n>Keine Konten gefunden</div>
        }
      </div>
    }
  `,
})
export class AccountSelectComponent {
  readonly options = input.required<AccountSelectOption[]>();

  /** Two-way bindable id of the selected option ('' = nothing selected). */
  readonly value = model<string>('');

  readonly disabled = input(false);
  readonly invalid = input(false);
  readonly placeholder = input<string>($localize`- bitte auswählen -`);
  /**
   * Renders the options' hierarchy depth as an indented tree (└─ markers),
   * like the account list. Flat name list when disabled (default).
   */
  readonly hierarchical = input(false);

  protected readonly itemHeight = ITEM_HEIGHT;

  readonly open = signal(false);
  readonly search = signal('');
  readonly dropUp = signal(false);
  readonly highlightedIndex = signal(0);

  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly searchInput = viewChild<ElementRef<HTMLInputElement>>('searchInput');
  private readonly viewport = viewChild(CdkVirtualScrollViewport);

  readonly selected = computed(() => {
    const v = this.value();
    if (!v) return null;
    const option = this.options().find(o => o.id === v);
    // Group accounts are not displayed at all, not even when selected.
    if (option?.group) return null;
    return option ?? { id: v, name: v };
  });

  readonly filtered = computed(() => {
    const q = this.search().trim().toLowerCase();
    const options = this.options().filter(o => !o.group);
    if (!q) return options;
    return options.filter(o => o.name.toLowerCase().includes(q));
  });

  /** Shrinks the list viewport for short option lists. */
  readonly viewportHeight = computed(() =>
    Math.max(1, Math.min(this.filtered().length, VISIBLE_ITEM_COUNT)) * ITEM_HEIGHT,
  );

  constructor() {
    // Keep the keyboard highlight in bounds and scrolled into view.
    effect(() => {
      const index = this.highlightedIndex();
      const items = this.filtered();
      if (index >= items.length) {
        this.highlightedIndex.set(Math.max(0, items.length - 1));
        return;
      }
      if (this.open()) {
        this.viewport()?.scrollToIndex(index);
      }
    });
  }

  toggle(): void {
    if (this.open()) {
      this.close();
    } else {
      this.openDropdown();
    }
  }

  /** Indent depth of an option; only rendered in hierarchical mode. */
  protected optionDepth(option: AccountSelectOption | null | undefined): number {
    return option?.depth ?? 0;
  }

  openDropdown(): void {
    if (this.disabled() || this.open()) return;

    // Drop up when there is not enough space below the trigger.
    const rect = this.host.nativeElement.getBoundingClientRect();
    const dropdownHeight = VISIBLE_ITEM_COUNT * ITEM_HEIGHT + 40;
    const spaceBelow = window.innerHeight - rect.bottom;
    this.dropUp.set(spaceBelow < dropdownHeight && rect.top > spaceBelow);

    this.search.set('');
    this.highlightedIndex.set(this.firstEnabledIndex(this.filtered()));
    this.open.set(true);
    setTimeout(() => this.searchInput()?.nativeElement.focus());
  }

  close(): void {
    if (!this.open()) return;
    this.open.set(false);
  }

  select(option: AccountSelectOption): void {
    if (option.disabled) return;
    this.value.set(option.id);
    this.close();
  }

  onSearchInput(event: Event): void {
    this.search.set((event.target as HTMLInputElement).value);
    this.highlightedIndex.set(this.firstEnabledIndex(this.filtered()));
  }

  onSearchKeydown(event: KeyboardEvent): void {
    switch (event.key) {
      case 'ArrowDown':
        event.preventDefault();
        this.moveHighlight(1);
        break;
      case 'ArrowUp':
        event.preventDefault();
        this.moveHighlight(-1);
        break;
      case 'Enter':
        event.preventDefault();
        {
          const option = this.filtered()[this.highlightedIndex()];
          if (option) this.select(option);
        }
        break;
      case 'Tab':
        this.close();
        break;
    }
  }

  /** Closes when a click lands outside the host element. */
  protected onDocumentClick(event: MouseEvent): void {
    if (!this.open()) return;
    const target = event.target as Node | null;
    if (target && !this.host.nativeElement.contains(target)) {
      this.close();
    }
  }

  private moveHighlight(direction: number): void {
    const items = this.filtered();
    if (items.length === 0) return;

    let index = this.highlightedIndex();
    do {
      index += direction;
    } while (index >= 0 && index < items.length && items[index].disabled);
    index = Math.min(Math.max(index, 0), items.length - 1);
    this.highlightedIndex.set(index);
  }

  private firstEnabledIndex(options: AccountSelectOption[]): number {
    const index = options.findIndex(o => !o.disabled);
    return index === -1 ? 0 : index;
  }
}
