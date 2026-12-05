import { memo } from 'react';
import { Handle, Position, type NodeProps } from 'reactflow';
import { Check, Lock, Sparkles, ChevronRight } from 'lucide-react';
import type { StarNodeData } from '../types';

const STATUS_META = {
  locked: { label: '未点亮', icon: Lock },
  unlocked: { label: '可探索', icon: Sparkles },
  completed: { label: '已点亮', icon: Check },
} as const;

function CustomNode({ data }: NodeProps<StarNodeData>) {
  const meta = STATUS_META[data.status];
  const Icon = meta.icon;

  const shell =
    data.status === 'locked'
      ? 'border-white/15 bg-white/[0.04] opacity-60 grayscale'
      : data.status === 'completed'
        ? 'node-completed border-amber-400/80 bg-amber-400/[0.06]'
        : 'node-unlocked border-blue-400/80 bg-blue-500/[0.07]';

  const iconColor =
    data.status === 'locked'
      ? 'text-white/40'
      : data.status === 'completed'
        ? 'text-amber-300'
        : 'text-blue-300';

  const badgeClass =
    data.status === 'locked'
      ? 'bg-white/10 text-white/45'
      : data.status === 'completed'
        ? 'bg-amber-400/15 text-amber-200'
        : 'bg-blue-400/15 text-blue-200';

  return (
    <div
      className={`w-[160px] rounded-2xl border p-3 text-white backdrop-blur-md transition-all ${shell}`}
      data-status={data.status}
      data-title={data.title}
      data-testid={`star-node-${data.status}`}
      role="button"
      tabIndex={0}
      aria-label={`${meta.label}：${data.title}`}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          e.stopPropagation();
          e.currentTarget.click();
        }
      }}
    >
      <Handle type="target" position={Position.Top} />

      <div className="flex items-center justify-between">
        <span
          className={`inline-flex items-center gap-1 rounded-full px-1.5 py-0.5 text-[9px] font-medium ${badgeClass}`}
        >
          <Icon size={9} strokeWidth={2.5} className={iconColor} />
          {meta.label}
        </span>
        <span className="text-[9px] tabular-nums text-white/30">
          {data.status === 'completed' ? '★' : '☆'}
        </span>
      </div>

      <h3 className="mt-2 text-[12px] font-semibold leading-[1.3] tracking-wide">{data.title}</h3>
      <p className="mt-1 line-clamp-2 text-[10px] leading-relaxed text-white/50">{data.desc}</p>

      <div className="mt-2 flex items-center justify-between border-t border-white/5 pt-1.5">
        <span className="text-[9px] text-white/35">
          {data.status === 'locked' ? '完成上一步解锁' : '点击查看要点'}
        </span>
        <ChevronRight size={11} className={iconColor} />
      </div>

      <Handle type="source" position={Position.Bottom} />
    </div>
  );
}

export default memo(CustomNode);
