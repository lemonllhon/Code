import {
  ClipboardCopyIcon,
  DownloadIcon,
  PaperclipIcon,
  PenLineIcon,
  SquareIcon,
  Undo2Icon,
} from "lucide-react";
import { type PointerEvent, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button.js";
import { toast } from "@/components/ui/toast.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";

interface Point {
  x: number;
  y: number;
}

type MarkupTool = "pen" | "redact";

type MarkupItem = { kind: "pen"; points: Point[] } | { kind: "redact"; start: Point; end: Point };

function paintStroke(ctx: CanvasRenderingContext2D, points: Point[], startIndex: number) {
  const start = points[startIndex];
  if (!start) return;
  ctx.beginPath();
  ctx.moveTo(start.x, start.y);
  // A tap is a dot, including on touch screens.
  ctx.lineTo(start.x + 0.01, start.y);
  for (let index = startIndex + 1; index < points.length; index++) {
    const point = points[index]!;
    ctx.lineTo(point.x, point.y);
  }
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  ctx.lineWidth = Math.max(3, Math.min(ctx.canvas.width, ctx.canvas.height) / 100);
  ctx.strokeStyle = "#e5243b";
  ctx.stroke();
}

function paintRedactBox(ctx: CanvasRenderingContext2D, start: Point, end: Point, preview = false) {
  const x = Math.min(start.x, end.x);
  const y = Math.min(start.y, end.y);
  const w = Math.max(4, Math.abs(end.x - start.x));
  const h = Math.max(4, Math.abs(end.y - start.y));
  ctx.fillStyle = "#111111";
  ctx.fillRect(x, y, w, h);
  if (preview) {
    ctx.save();
    ctx.strokeStyle = "#ffffff";
    ctx.lineWidth = Math.max(1.5, Math.min(ctx.canvas.width, ctx.canvas.height) / 300);
    ctx.setLineDash([6, 4]);
    ctx.strokeRect(x, y, w, h);
    ctx.restore();
  }
}

function paintItem(ctx: CanvasRenderingContext2D, item: MarkupItem, preview = false) {
  if (item.kind === "pen") paintStroke(ctx, item.points, 0);
  else paintRedactBox(ctx, item.start, item.end, preview);
}

function encodePng(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob) resolve(blob);
      else reject(new Error("Could not encode annotated image"));
    }, "image/png");
  });
}

export function ImageMarkup({
  src,
  onSave,
  onAttach,
  saving,
}: {
  src: string;
  onSave: (blob: Blob) => Promise<void>;
  onAttach?: (encode: () => Promise<Blob>) => Promise<void>;
  saving: boolean;
}) {
  const { intl } = useLCodeIntl();
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const imageRef = useRef<HTMLImageElement | null>(null);
  const items = useRef<MarkupItem[]>([]);
  const active = useRef<{ pointerId: number; item: MarkupItem } | null>(null);
  const [tool, setTool] = useState<MarkupTool>("pen");
  const [status, setStatus] = useState<"loading" | "ready" | "error">("loading");
  const [count, setCount] = useState(0);
  const [busy, setBusy] = useState(false);
  const [drawing, setDrawing] = useState(false);

  useEffect(() => {
    const image = new Image();
    image.onload = () => {
      const canvas = canvasRef.current;
      const ctx = canvas?.getContext("2d");
      if (!canvas || !ctx || image.naturalWidth * image.naturalHeight > 24_000_000) {
        setStatus("error");
        return;
      }
      canvas.width = image.naturalWidth;
      canvas.height = image.naturalHeight;
      ctx.drawImage(image, 0, 0);
      imageRef.current = image;
      setStatus("ready");
    };
    image.onerror = () => setStatus("error");
    image.src = src;
    return () => {
      image.onload = null;
      image.onerror = null;
    };
  }, [src]);

  const repaint = (previewItem?: MarkupItem) => {
    const ctx = canvasRef.current?.getContext("2d");
    const image = imageRef.current;
    if (!ctx || !image) return;
    ctx.clearRect(0, 0, ctx.canvas.width, ctx.canvas.height);
    ctx.drawImage(image, 0, 0);
    for (const item of items.current) paintItem(ctx, item, false);
    if (previewItem) paintItem(ctx, previewItem, true);
  };

  const pointAt = (event: PointerEvent<HTMLCanvasElement>): Point => {
    const canvas = event.currentTarget;
    const bounds = canvas.getBoundingClientRect();
    return {
      x: Math.max(0, Math.min(1, (event.clientX - bounds.left) / bounds.width)) * canvas.width,
      y: Math.max(0, Math.min(1, (event.clientY - bounds.top) / bounds.height)) * canvas.height,
    };
  };

  const start = (event: PointerEvent<HTMLCanvasElement>) => {
    if (status !== "ready" || event.button !== 0 || active.current) return;
    const ctx = event.currentTarget.getContext("2d");
    if (!ctx) return;
    const pt = pointAt(event);
    const item: MarkupItem =
      tool === "redact" ? { kind: "redact", start: pt, end: pt } : { kind: "pen", points: [pt] };
    event.currentTarget.setPointerCapture(event.pointerId);
    active.current = { pointerId: event.pointerId, item };
    setDrawing(true);
    if (item.kind === "pen") paintStroke(ctx, item.points, 0);
    else repaint(item);
  };

  const move = (event: PointerEvent<HTMLCanvasElement>) => {
    const current = active.current;
    if (current?.pointerId !== event.pointerId) return;
    const ctx = event.currentTarget.getContext("2d");
    if (!ctx) return;
    const pt = pointAt(event);
    if (current.item.kind === "pen") {
      current.item.points.push(pt);
      paintStroke(ctx, current.item.points, current.item.points.length - 2);
    } else {
      current.item.end = pt;
      repaint(current.item);
    }
  };

  const finish = (event: PointerEvent<HTMLCanvasElement>, commit: boolean) => {
    const current = active.current;
    if (current?.pointerId !== event.pointerId) return;
    active.current = null;
    setDrawing(false);
    if (commit) {
      items.current.push(current.item);
      setCount(items.current.length);
    }
    // 松开涂黑框后重绘去除虚线预览框，确保导出的 PNG 只有纯黑遮挡像素。
    if (!commit || current.item.kind === "redact") {
      repaint();
    }
  };

  const exportImage = async (action: "copy" | "save" | "attach") => {
    const canvas = canvasRef.current;
    if (!canvas || active.current || busy || saving) return;
    setBusy(true);
    try {
      if (action === "attach") {
        await onAttach?.(async () => {
          const png = await encodePng(canvas);
          if (!canvas.isConnected) throw new Error("Image preview closed");
          return png;
        });
      } else if (action === "copy") {
        await navigator.clipboard.write([new ClipboardItem({ "image/png": encodePng(canvas) })]);
        toast(intl.formatMessage({ id: "markdownImage.markupCopied" }));
      } else {
        await onSave(await encodePng(canvas));
      }
    } catch {
      toast(intl.formatMessage({ id: "markdownImage.markupExportFailed" }));
    } finally {
      setBusy(false);
    }
  };

  const actionsDisabled = count === 0 || busy || drawing || saving;
  return (
    <div className="flex size-full min-h-0 min-w-0 flex-col items-center justify-center gap-2">
      <div className="flex min-h-0 w-full flex-1 items-center justify-center">
        <canvas
          aria-label={intl.formatMessage({ id: "markdownImage.markupDraw" })}
          className="max-h-full max-w-full touch-none cursor-crosshair rounded-xl bg-background shadow-2xl"
          hidden={status !== "ready"}
          onLostPointerCapture={(event) => finish(event, false)}
          onPointerCancel={(event) => finish(event, false)}
          onPointerDown={start}
          onPointerMove={move}
          onPointerUp={(event) => finish(event, true)}
          ref={canvasRef}
        />
        {status === "error" ? (
          <p role="alert" className="text-ui-base text-foreground">
            {intl.formatMessage({ id: "markdownImage.markupUnavailable" })}
          </p>
        ) : null}
      </div>
      <div className="flex max-w-full shrink-0 flex-wrap items-center justify-center gap-1.5 rounded-full border border-popover-border bg-popover p-1 shadow-md">
        <Button
          type="button"
          size="icon-md"
          variant={tool === "pen" ? "secondary" : "ghost"}
          aria-label={intl.formatMessage({ id: "markdownImage.markupToolPen" })}
          aria-pressed={tool === "pen"}
          disabled={drawing || busy || saving}
          onClick={() => setTool("pen")}
        >
          <PenLineIcon />
        </Button>
        <Button
          type="button"
          size="icon-md"
          variant={tool === "redact" ? "secondary" : "ghost"}
          aria-label={intl.formatMessage({ id: "markdownImage.markupToolRedact" })}
          aria-pressed={tool === "redact"}
          disabled={drawing || busy || saving}
          onClick={() => setTool("redact")}
        >
          <SquareIcon className="fill-current" />
        </Button>
        <span className="mx-0.5 h-5 w-px bg-border/80" aria-hidden="true" />
        <Button
          type="button"
          size="icon-md"
          variant="ghost"
          aria-label={intl.formatMessage({ id: "markdownImage.markupUndo" })}
          disabled={actionsDisabled}
          onClick={() => {
            items.current.pop();
            setCount(items.current.length);
            repaint();
          }}
        >
          <Undo2Icon />
        </Button>
        {typeof ClipboardItem !== "undefined" &&
        typeof navigator.clipboard?.write === "function" ? (
          <Button
            type="button"
            size="icon-md"
            variant="ghost"
            aria-label={intl.formatMessage({ id: "markdownImage.markupCopy" })}
            disabled={actionsDisabled}
            onClick={() => void exportImage("copy")}
          >
            <ClipboardCopyIcon />
          </Button>
        ) : null}
        <Button
          type="button"
          size="icon-md"
          variant="ghost"
          aria-label={intl.formatMessage({ id: "markdownImage.markupSave" })}
          disabled={actionsDisabled}
          onClick={() => void exportImage("save")}
        >
          <DownloadIcon />
        </Button>
        {onAttach ? (
          <Button
            type="button"
            size="sm"
            variant="secondary"
            disabled={actionsDisabled}
            onClick={() => void exportImage("attach")}
          >
            <PaperclipIcon />
            {intl.formatMessage({ id: "markdownImage.markupAttach" })}
          </Button>
        ) : null}
      </div>
    </div>
  );
}
