"use client"

import * as React from "react"
import { Slider as SliderPrimitive } from "radix-ui"

import { cn } from "@/lib/utils"

function Slider({
  className,
  defaultValue,
  value,
  min = 0,
  max = 100,
  thumbLabels,
  valueText,
  onKeyDownCapture,
  onValueChange,
  onValueCommit,
  disabled,
  ...props
}: React.ComponentProps<typeof SliderPrimitive.Root> & {
  /** Accessible name of each thumb, in order ("Minimum year", "Maximum year"). */
  thumbLabels?: string[]
  /** How a thumb's value is read aloud when it is not the number itself ("5.0 arc-minutes"). */
  valueText?: (value: number) => string
}) {
  const _values = React.useMemo(
    () =>
      Array.isArray(value)
        ? value
        : Array.isArray(defaultValue)
          ? defaultValue
          : [min, max],
    [value, defaultValue, min, max]
  )

  return (
    <SliderPrimitive.Root
      data-slot="slider"
      defaultValue={defaultValue}
      value={value}
      min={min}
      max={max}
      disabled={disabled}
      onValueChange={onValueChange}
      onValueCommit={onValueCommit}
      onKeyDownCapture={(event) => {
        onKeyDownCapture?.(event)
        if (event.defaultPrevented) return
        // Radix sends Home/End to the first/last thumb whichever has focus; they
        // belong to the focused one: Home to its lowest, End to its highest value
        // (a thumb stops at its neighbour).
        if (disabled || (event.key !== "Home" && event.key !== "End")) return
        const thumbs = Array.from(event.currentTarget.querySelectorAll('[role="slider"]'))
        const index = thumbs.findIndex((t) => t === event.target)
        if (index < 0 || _values.length < 2) return
        event.preventDefault()
        event.stopPropagation()
        const next = [..._values]
        next[index] =
          event.key === "Home" ? (next[index - 1] ?? min) : (next[index + 1] ?? max)
        if (next[index] === _values[index]) return
        onValueChange?.(next)
        onValueCommit?.(next)
      }}
      className={cn(
        "relative flex w-full touch-none items-center select-none data-[disabled]:opacity-50 data-[orientation=vertical]:h-full data-[orientation=vertical]:min-h-44 data-[orientation=vertical]:w-auto data-[orientation=vertical]:flex-col",
        className
      )}
      {...props}
    >
      <SliderPrimitive.Track
        data-slot="slider-track"
        className={cn(
          "relative grow overflow-hidden rounded-full bg-border data-[orientation=horizontal]:h-1.5 data-[orientation=horizontal]:w-full data-[orientation=vertical]:h-full data-[orientation=vertical]:w-1.5"
        )}
      >
        <SliderPrimitive.Range
          data-slot="slider-range"
          className={cn(
            "absolute bg-primary data-[orientation=horizontal]:h-full data-[orientation=vertical]:w-full"
          )}
        />
      </SliderPrimitive.Track>
      {Array.from({ length: _values.length }, (_, index) => (
        <SliderPrimitive.Thumb
          data-slot="slider-thumb"
          key={index}
          aria-label={thumbLabels?.[index]}
          aria-valuetext={valueText ? valueText(_values[index]) : undefined}
          className="block size-4 shrink-0 rounded-full border-[3px] border-primary bg-white ring-ring/50 transition-[color,box-shadow] hover:ring-4 focus-visible:ring-4 focus-visible:outline-hidden disabled:pointer-events-none disabled:opacity-50"
        />
      ))}
    </SliderPrimitive.Root>
  )
}

export { Slider }
