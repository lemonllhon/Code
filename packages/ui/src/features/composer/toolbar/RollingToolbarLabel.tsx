import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import { AnimatePresence, motion } from "motion/react";
import { cn } from "@/shared/lib/utils.js";

const RollingToolbarLabelResetContext = createContext<string | null>(null);

/** 为同一作用域下的所有 RollingToolbarLabel 注入复位键（如会话 ID），跨作用域直切不滚动。 */
export function RollingToolbarLabelResetScope({
  resetKey,
  children,
}: {
  resetKey: string | null;
  children: ReactNode;
}) {
  return (
    <RollingToolbarLabelResetContext.Provider value={resetKey}>
      {children}
    </RollingToolbarLabelResetContext.Provider>
  );
}

const LABEL_ROLL_TRANSITION = {
  duration: 0.2,
  ease: [0.4, 0, 0.2, 1],
} as const;

const LABEL_ROOT_CLASS_NAME =
  "relative inline-flex h-[1.3em] min-w-0 items-center overflow-hidden whitespace-nowrap leading-[1.25]";
const LABEL_CONTENT_CLASS_NAME = "inline-flex min-w-0 whitespace-nowrap leading-[1.25]";

function usePrefersReducedMotion() {
  const [prefersReducedMotion, setPrefersReducedMotion] = useState(false);

  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
      return;
    }

    const query = window.matchMedia("(prefers-reduced-motion: reduce)");
    const update = () => {
      setPrefersReducedMotion(query.matches);
    };
    update();

    if (typeof query.addEventListener === "function") {
      query.addEventListener("change", update);
      return () => {
        query.removeEventListener("change", update);
      };
    }

    query.addListener(update);
    return () => {
      query.removeListener(update);
    };
  }, []);

  return prefersReducedMotion;
}

export function RollingToolbarLabel({
  label,
  className,
  prefix,
  prefixClassName,
  value,
  reducedMotionOverride,
  reserveLabels,
  resetKey,
}: {
  label: string;
  className?: string;
  prefix?: string;
  prefixClassName?: string;
  value?: string;
  /** 供确定性渲染环境覆盖系统媒体查询；生产调用保持未定义。 */
  reducedMotionOverride?: boolean;
  /** 用当前目录的全部标签预留宽度，防止浮层锚点随文字滚动改变。 */
  reserveLabels?: readonly string[];
  /**
   * 原因：跨会话切换时 AnimatePresence 会把旧会话模型/档位滚动滑出，与新会话标签叠加形成重影。
   * 修复依据：传入会话键作为 AnimatePresence 的 key，跨会话时直接复位不播放滚动动画，
   * 同会话内切模型/思考档位仍保留 200ms 平滑滚动。
   */
  resetKey?: string | null;
}) {
  const prefersReducedMotion = usePrefersReducedMotion();
  const contextResetKey = useContext(RollingToolbarLabelResetContext);
  const effectiveResetKey = resetKey === undefined ? contextResetKey : resetKey;
  const reducedMotion = reducedMotionOverride ?? prefersReducedMotion;
  const content =
    prefix !== undefined && value !== undefined ? (
      <>
        <span className={prefixClassName}>{prefix}</span>
        <span>{value}</span>
      </>
    ) : (
      label
    );

  const reserveSpace = Boolean(reserveLabels?.length);
  const rootClassName = cn(
    LABEL_ROOT_CLASS_NAME,
    reserveSpace ? "inline-grid" : undefined,
    className,
  );
  const contentClassName = cn(
    LABEL_CONTENT_CLASS_NAME,
    reserveSpace ? "col-start-1 row-start-1" : undefined,
  );
  const widthReservations = reserveSpace
    ? [...new Set(reserveLabels)].map((text) => (
        <span
          key={text}
          aria-hidden="true"
          className="invisible col-start-1 row-start-1 whitespace-nowrap"
        >
          {text}
        </span>
      ))
    : null;

  if (reducedMotion) {
    // 修复依据：旧 reduced-motion 分支比动画分支少一层，Composer 的位置选择器会把
    // provider/model 两段直接设为 block，固定高度按钮因此换行并裁掉 model。两种模式
    // 必须保留同一层级，只让内层是否使用 motion 产生差异。
    return (
      <span className={rootClassName} data-toolbar-label-root="true" title={label}>
        {widthReservations}
        <span className={contentClassName} data-toolbar-label-content="true">
          {content}
        </span>
      </span>
    );
  }

  return (
    <span className={rootClassName} data-toolbar-label-root="true" title={label}>
      {widthReservations}
      <AnimatePresence key={effectiveResetKey ?? undefined} initial={false} mode="popLayout">
        <motion.span
          key={label}
          className={contentClassName}
          data-toolbar-label-content="true"
          initial={{ y: "0.75em", opacity: 0 }}
          animate={{ y: 0, opacity: 1 }}
          exit={{ y: "-0.75em", opacity: 0 }}
          transition={LABEL_ROLL_TRANSITION}
        >
          {content}
        </motion.span>
      </AnimatePresence>
    </span>
  );
}
