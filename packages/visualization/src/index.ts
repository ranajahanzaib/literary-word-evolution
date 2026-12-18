import { scaleLinear } from "d3-scale";
import { gsap } from "gsap";

export function radialPosition(index: number, count: number) {
  const angle = scaleLinear()
    .domain([0, Math.max(1, count)])
    .range([-Math.PI / 2, (3 * Math.PI) / 2])(index);
  return { x: 280 + Math.cos(angle) * 178, y: 204 + Math.sin(angle) * 145 };
}

export function chartScale(max: number, bottom: number, top: number, logarithmic: boolean) {
  const transform = (value: number) => logarithmic ? Math.log1p(Math.max(0, value)) : value;
  const scale = scaleLinear().domain([0, transform(max) || 1]).range([bottom, top]);
  return (value: number) => scale(transform(value));
}

export function animateSelection(element: HTMLElement) {
  if (window.matchMedia("(prefers-reduced-motion: reduce)").matches ||
      document.documentElement.dataset.reducedMotion === "true") return () => {};
  const animation = gsap.fromTo(element, { opacity: 0.75 }, {
    opacity: 1, duration: 0.15, clearProps: "opacity",
  });
  return () => { animation.kill(); gsap.set(element, { clearProps: "opacity" }); };
}
