import type { ComponentProps } from 'react';
import { ChartContainer } from './ui/chart';
import { cn } from '../lib/utils';

const config = {
  loadMW: { label: 'Site consumption', color: 'hsl(var(--chart-load))' },
  pvToLoadMW: { label: 'PV to site', color: 'hsl(var(--chart-1))' },
  batteryToLoadMW: { label: 'BESS discharge', color: 'hsl(var(--chart-2))' },
  exportMW: { label: 'PV export', color: 'hsl(var(--chart-3))' },
  batteryCharge: { label: 'PV to battery', color: 'hsl(var(--chart-4))' },
  pvChargeMW: { label: 'PV to battery', color: 'hsl(var(--chart-4))' },
  median: { label: 'Median', color: 'hsl(var(--chart-3))' },
  min: { label: 'Minimum', color: 'hsl(var(--muted-foreground))' },
  max: { label: 'Maximum', color: 'hsl(var(--muted-foreground))' },
  socMWh: { label: 'State of charge', color: 'hsl(var(--chart-5))' },
};

export default function ModelChart({ className, ...props }: Omit<ComponentProps<typeof ChartContainer>, 'config'> & {
  config?: ComponentProps<typeof ChartContainer>['config'];
}) {
  return <ChartContainer config={config} className={cn('h-full w-full aspect-auto', className)} {...props} />;
}
