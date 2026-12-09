import {
  Directive,
  Input,
  Renderer2,
  ElementRef,
  OnInit,
  OnDestroy,
  NgZone,
  inject,
} from '@angular/core';
import { fromEvent, merge, Subject } from 'rxjs';
import { takeUntil } from 'rxjs/operators';
import { ResizableDirective } from './resizable.directive';
import { Edges } from './interfaces/edges.interface';
import { IS_TOUCH_DEVICE } from './util/is-touch-device';
import { isTouchEvent } from './util/is-touch-event';

/**
 * An element placed inside a `mwlResizable` directive to be used as a drag and resize handle
 *
 * For example
 *
 * ```html
 * <div mwlResizable>
 *   <div mwlResizeHandle [resizeEdges]="{bottom: true, right: true}"></div>
 * </div>
 * ```
 * Or in case they are sibling elements:
 * ```html
 * <div mwlResizable #resizableElement="mwlResizable"></div>
 * <div mwlResizeHandle [resizableContainer]="resizableElement" [resizeEdges]="{bottom: true, right: true}"></div>
 * ```
 */
@Directive({ selector: '[mwlResizeHandle]' })
export class ResizeHandleDirective implements OnInit, OnDestroy {
  private renderer = inject(Renderer2);
  private element = inject(ElementRef);
  private zone = inject(NgZone);
  private resizableDirective = inject(ResizableDirective, { optional: true });

  /**
   * The `Edges` object that contains the edges of the parent element that dragging the handle will trigger a resize on
   */
  @Input() resizeEdges: Edges = {};
  /**
   * Reference to ResizableDirective in case if handle is not located inside of element with ResizableDirective
   */
  @Input() resizableContainer: ResizableDirective;

  private eventListeners: {
    touchmove?: () => void;
    mousemove?: () => void;
    [key: string]: (() => void) | undefined;
  } = {};

  private destroy$ = new Subject<void>();

  ngOnInit(): void {
    this.zone.runOutsideAngular(() => {
      this.listenOnTheHost<PointerEvent>('pointerdown').subscribe((event) => {
        this.trackPointer(event);
      });

      this.listenOnTheHost<MouseEvent>('mousedown').subscribe((event) => {
        this.onMousedown(event, event.clientX, event.clientY);
      });

      this.listenOnTheHost<MouseEvent>('mouseup').subscribe((event) => {
        this.onMouseup(event.clientX, event.clientY);
      });

      if (IS_TOUCH_DEVICE) {
        this.listenOnTheHost<TouchEvent>('touchstart').subscribe((event) => {
          this.onMousedown(
            event,
            event.touches[0].clientX,
            event.touches[0].clientY,
          );
        });

        merge(
          this.listenOnTheHost<TouchEvent>('touchend'),
          this.listenOnTheHost<TouchEvent>('touchcancel'),
        ).subscribe((event) => {
          this.onMouseup(
            event.changedTouches[0].clientX,
            event.changedTouches[0].clientY,
          );
        });
      }
    });
  }

  ngOnDestroy(): void {
    this.destroy$.next();
    this.unsubscribeEventListeners();
    this.stopTrackingPointer();
  }

  /**
   * @hidden
   */
  onMousedown(
    event: MouseEvent | TouchEvent,
    clientX: number,
    clientY: number,
  ): void {
    if (event.cancelable && !isTouchEvent(event)) {
      event.preventDefault();
    }
    if (!this.eventListeners.touchmove) {
      this.eventListeners.touchmove = this.renderer.listen(
        this.element.nativeElement,
        'touchmove',
        (touchMoveEvent: TouchEvent) => {
          this.onMousemove(
            touchMoveEvent,
            touchMoveEvent.targetTouches[0].clientX,
            touchMoveEvent.targetTouches[0].clientY,
          );
        },
      );
    }
    if (!this.eventListeners.mousemove) {
      this.eventListeners.mousemove = this.renderer.listen(
        this.element.nativeElement,
        'mousemove',
        (mouseMoveEvent: MouseEvent) => {
          this.onMousemove(
            mouseMoveEvent,
            mouseMoveEvent.clientX,
            mouseMoveEvent.clientY,
          );
        },
      );
    }
    this.resizable.mousedown.next({
      clientX,
      clientY,
      edges: this.resizeEdges,
    });
  }

  /**
   * @hidden
   */
  onMouseup(clientX: number, clientY: number): void {
    this.unsubscribeEventListeners();
    this.resizable.mouseup.next({
      clientX,
      clientY,
      edges: this.resizeEdges,
    });
  }

  // directive might be passed from DI or as an input
  private get resizable(): ResizableDirective {
    return this.resizableDirective || this.resizableContainer;
  }

  private onMousemove(
    event: MouseEvent | TouchEvent,
    clientX: number,
    clientY: number,
  ): void {
    this.resizable.mousemove.next({
      clientX,
      clientY,
      edges: this.resizeEdges,
      event,
    });
  }

  /**
   * Captures the pointer on the handle once a press starts to move, so a
   * release over an iframe still reaches this document as a `mouseup` instead
   * of going to the iframe. Waiting for movement leaves a plain click on the
   * handle, or on a control inside it, with its usual target.
   */
  private trackPointer(down: PointerEvent): void {
    this.stopTrackingPointer();
    if (down.pointerType !== 'mouse' || down.button !== 0) {
      return;
    }
    const handle: HTMLElement = this.element.nativeElement;
    const { pointerId } = down;
    let captured = false;

    const onMove = (event: PointerEvent) => {
      if (event.pointerId !== pointerId) {
        return;
      }
      if (event.buttons === 0) {
        // The release was lost; don't leave later moves routed to the handle.
        this.stopTrackingPointer();
      } else if (!captured) {
        captured = capture(handle, pointerId);
      }
    };
    const onUp = (event: PointerEvent) => {
      if (event.pointerId !== pointerId) {
        return;
      }
      if (captured && !isOver(handle, event)) {
        // Captured, the click that follows targets the handle and would
        // bubble through the resizable; without capture it would not have.
        swallowNextClickOn(handle);
      }
      // The browser releases the capture itself after this event, which keeps
      // the matching mouseup routed to the handle.
      captured = false;
      this.stopTrackingPointer();
    };

    const unlisten = [
      this.renderer.listen('document', 'pointermove', onMove),
      this.renderer.listen('document', 'pointerup', onUp),
      this.renderer.listen('document', 'pointercancel', onUp),
    ];
    this.stopTrackingPointer = () => {
      unlisten.forEach((remove) => remove());
      if (captured && handle.hasPointerCapture(pointerId)) {
        handle.releasePointerCapture(pointerId);
      }
      this.stopTrackingPointer = noop;
    };
  }

  private stopTrackingPointer: () => void = noop;

  private unsubscribeEventListeners(): void {
    Object.keys(this.eventListeners).forEach((type) => {
      (this as any).eventListeners[type]();
      delete this.eventListeners[type];
    });
  }

  private listenOnTheHost<T extends Event>(eventName: string) {
    return fromEvent<T>(this.element.nativeElement, eventName).pipe(
      takeUntil(this.destroy$),
    );
  }
}

function noop(): void {}

function capture(element: HTMLElement, pointerId: number): boolean {
  try {
    element.setPointerCapture(pointerId);
    return true;
  } catch {
    // A synthetic pointer event carries no active pointer id, so it can't be captured.
    return false;
  }
}

function isOver(element: HTMLElement, event: PointerEvent): boolean {
  const hit = element.ownerDocument.elementFromPoint(
    event.clientX,
    event.clientY,
  );
  return !!hit && element.contains(hit);
}

function swallowNextClickOn(element: HTMLElement): void {
  const view = element.ownerDocument.defaultView;
  if (!view) {
    return;
  }
  const onClick = (event: MouseEvent) => {
    if (event.target instanceof Node && element.contains(event.target)) {
      event.stopImmediatePropagation();
      event.preventDefault();
    }
  };
  view.addEventListener('click', onClick, { capture: true, once: true });
  // The click comes in the same task as the pointerup, if it comes at all.
  view.setTimeout(() =>
    view.removeEventListener('click', onClick, { capture: true }),
  );
}
