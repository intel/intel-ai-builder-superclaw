export type CircularProgressProps = {
  pct: number;
  done: boolean;
  size?: number;
};

// When done, the ring closes in the success colour, spins once, then draws a check.
export default function CircularProgress(props: CircularProgressProps) {
  const size = () => props.size ?? 34;
  const stroke = 3;
  const radius = () => (size() - stroke) / 2;
  const circumference = () => 2 * Math.PI * radius();
  const offset = () =>
    circumference() - ((props.done ? 100 : Math.max(0, Math.min(100, props.pct))) / 100) * circumference();
  // Done state matches the CheckCircle2 icon other toasts use (18px at the 32px ring).
  const checkPath = () => "M 9 12 L 11 14 L 15 10";
  const doneScale = () => 18 / 32;

  return (
    <div class="relative flex shrink-0 items-center justify-center" style={`width: ${size()}px; height: ${size()}px`}>
      <svg
        class="absolute inset-0 transition-transform duration-700 ease-out"
        style={`transform: rotate(${props.done ? 360 : 0}deg) scale(${props.done ? doneScale() : 1})`}
        viewBox={`0 0 ${size()} ${size()}`}
      >
        <circle cx={size() / 2} cy={size() / 2} r={radius()} fill="none" stroke="currentColor" stroke-width={stroke} class="text-dls-faint" />
        <circle
          cx={size() / 2}
          cy={size() / 2}
          r={radius()}
          fill="none"
          stroke="currentColor"
          stroke-width={stroke}
          stroke-linecap="round"
          stroke-dasharray={`${circumference()}`}
          stroke-dashoffset={offset()}
          class={`transition-[stroke-dashoffset,color] duration-1000 ease-linear ${
            props.done ? "text-dls-success-text" : "text-[rgb(var(--dls-accent-rgb)/1)]"
          }`}
          style="transform: rotate(-90deg); transform-origin: 50% 50%"
        />
        <path
          d={checkPath()}
          fill="none"
          stroke="currentColor"
          stroke-width="2"
          stroke-linecap="round"
          stroke-linejoin="round"
          transform={`scale(${size() / 24})`}
          pathLength="1"
          stroke-dasharray="1"
          stroke-dashoffset={props.done ? 0 : 1}
          class="text-dls-success-text transition-[stroke-dashoffset] duration-500 ease-out"
          style={`transition-delay: ${props.done ? 700 : 0}ms`}
        />
      </svg>
      <span
        class={`text-tiny font-medium text-dls-secondary tabular-nums transition-opacity duration-200 ${
          props.done ? "opacity-0" : "opacity-100"
        }`}
      >
        {props.pct > 0 ? `${Math.round(props.pct)}%` : ""}
      </span>
    </div>
  );
}
