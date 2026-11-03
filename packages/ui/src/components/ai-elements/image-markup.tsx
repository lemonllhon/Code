import { ClipboardCopyIcon, DownloadIcon, Undo2Icon } from "lucide-react";
import { type PointerEvent, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button.js";
import { toast } from "@/components/ui/toast.js";
import { useLCodeIntl } from "@/i18n/IntlProvider.js";

interface Point {
  x: number;
  y: number;
}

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
  saving,
}: {
  src: string;
  onSave: (blob: Blob) => Promise<void>;
  saving: boolean;
}) {
  const { intl } = useLCodeIntl();
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const imageRef = useRef<HTMLImageElement | null>(null);
  const strokes = useRef<Point[][]>([]);
  const active = useRef<{ pointerId: number; points: Point[] } | null>(null);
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

  const repaint = () => {
    const ctx = canvasRef.current?.getContext("2d");
    const image = imageRef.current;
    if (!ctx || !image) return;
    ctx.clearRect(0, 0, ctx.canvas.width, ctx.canvas.height);
    ctx.drawImage(image, 0, 0);
    for (const points of strokes.current) paintStroke(ctx, points, 0);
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
    const points = [pointAt(event)];
    event.currentTarget.setPointerCapture(event.pointerId);
    active.current = { pointerId: event.pointerId, points };
    setDrawing(true);
    paintStroke(ctx, points, 0);
  };

  const move = (event: PointerEvent<HTMLCanvasElement>) => {
    const stroke = active.current;
    if (stroke?.pointerId !== event.pointerId) return;
    const ctx = event.currentTarget.getContext("2d");
    if (!ctx) return;
    stroke.points.push(pointAt(event));
    paintStroke(ctx, stroke.points, stroke.points.length - 2);
  };

  const finish = (event: PointerEvent<HTMLCanvasElement>, commit: boolean) => {
    const stroke = active.current;
    if (stroke?.pointerId !== event.pointerId) return;
    active.current = null;
    setDrawing(false);
    if (commit) {
      strokes.current.push(stroke.points);
      setCount(strokes.current.length);
    } else {
      repaint();
    }
  };

  const exportImage = async (copy: boolean) => {
    const canvas = canvasRef.current;
    if (!canvas || active.current || busy || saving) return;
    setBusy(true);
    try {
      const png = encodePng(canvas);
      if (copy) {
        await navigator.clipboard.write([new ClipboardItem({ "image/png": png })]);
        toast(intl.formatMessage({ id: "markdownImage.markupCopied" }));
      } else {
        await onSave(await png);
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
      <div className="flex shrink-0 gap-2 rounded-full border border-popover-border bg-popover p-1 shadow-md">
        <Button
          type="button"
          size="icon-md"
          variant="ghost"
          aria-label={intl.formatMessage({ id: "markdownImage.markupUndo" })}
          disabled={actionsDisabled}
          onClick={() => {
            strokes.current.pop();
            setCount(strokes.current.length);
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
            onClick={() => void exportImage(true)}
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
          onClick={() => void exportImage(false)}
        >
          <DownloadIcon />
        </Button>
      </div>
    </div>
  );
}
