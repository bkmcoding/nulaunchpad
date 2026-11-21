import { useQuery } from '@tanstack/react-query';
import { Badge, httpErrorToHuman } from '@pterodactyl/sdk';
import { getAgentMetrics } from '../../api';
import { ServiceSection } from './ServicePrimitives';

/**
 * Live CPU, memory and GPU load for the Mac running the host agent. The agent
 * caches its own reading for a few seconds, so a 10 second poll costs one
 * sample per interval rather than one per request.
 */
export function HostMetricsSection() {
    const metricsQuery = useQuery({
        queryKey: ['nulaunchpad', 'host-metrics'],
        queryFn: getAgentMetrics,
        refetchInterval: 10_000,
        staleTime: 5_000,
        retry: false,
    });

    const metrics = metricsQuery.data?.metrics;

    const summary = metrics
        ? [
            metrics.gpu.model,
            metrics.host.cpu_count > 0 ? `${metrics.host.cpu_count} CPU cores` : null,
            metrics.host.os_version ? `macOS ${metrics.host.os_version}` : null,
            formatUptime(metrics.host.uptime_seconds),
        ].filter(Boolean).join(' · ')
        : '';

    return (
        <ServiceSection
            title="Host metrics"
            actions={<Badge tone="neutral" variant="soft">Every 10 s</Badge>}
        >
            {metricsQuery.isPending ? (
                <p role="status" className="nlp:text-sm nlp:text-muted-foreground">
                    Reading host metrics…
                </p>
            ) : metricsQuery.isError || !metrics ? (
                <p role="status" className="nlp:text-sm nlp:text-muted-foreground">
                    Host metrics are unavailable. {httpErrorToHuman(metricsQuery.error)}
                </p>
            ) : (
                <>
                    {summary ? (
                        <p className="nlp:text-xs nlp:text-muted-foreground">{summary}</p>
                    ) : null}
                    <div className="nlp:mt-4 nlp:grid nlp:min-w-0 nlp:gap-3 nlp:sm:grid-cols-3">
                        <MetricCard
                            label="CPU"
                            value={formatPercent(metrics.cpu.usage_percent)}
                            percent={metrics.cpu.usage_percent}
                            detail={metrics.cpu.load_average
                                ? `Load average ${metrics.cpu.load_average.map((value) => value.toFixed(2)).join(' / ')}`
                                : 'Load average is unavailable.'}
                        />
                        <MetricCard
                            label="Memory"
                            value={formatPercent(metrics.memory.used_percent)}
                            percent={metrics.memory.used_percent}
                            detail={[
                                `${formatBytes(metrics.memory.used_bytes)} of ${formatBytes(metrics.memory.total_bytes)} used`,
                                metrics.memory.swap_used_bytes !== null
                                    ? `swap ${formatBytes(metrics.memory.swap_used_bytes)}`
                                    : null,
                            ].filter(Boolean).join(' · ')}
                        />
                        <MetricCard
                            label="GPU"
                            value={formatPercent(metrics.gpu.utilization_percent)}
                            percent={metrics.gpu.utilization_percent}
                            detail={metrics.gpu.utilization_percent === null
                                ? 'GPU utilization is not reported on this Mac.'
                                : metrics.gpu.memory_used_bytes !== null
                                    ? `${formatBytes(metrics.gpu.memory_used_bytes)} GPU memory`
                                    : (metrics.gpu.model ?? 'GPU memory is not reported.')}
                        />
                    </div>
                </>
            )}
        </ServiceSection>
    );
}

function MetricCard({
    label,
    value,
    percent,
    detail,
}: {
    label: string;
    value: string;
    percent: number | null;
    detail: string;
}) {
    const width = percent === null ? 0 : Math.min(100, Math.max(0, percent));

    return (
        <div className="nlp:min-w-0 nlp:rounded-lg nlp:border nlp:border-border nlp:bg-sunken/40 nlp:p-3">
            <div className="nlp:flex nlp:items-baseline nlp:justify-between nlp:gap-2">
                <span className="nlp:text-xs nlp:font-medium nlp:uppercase nlp:tracking-wide nlp:text-muted-foreground">
                    {label}
                </span>
                <span className="nlp:text-lg nlp:font-semibold">{value}</span>
            </div>
            <div
                className="nlp:mt-2 nlp:h-1.5 nlp:w-full nlp:overflow-hidden nlp:rounded-full nlp:bg-muted"
                role="presentation"
            >
                <div
                    className="nlp:h-full nlp:rounded-full nlp:bg-primary"
                    style={{ width: `${width}%` }}
                />
            </div>
            <p className="nlp:mt-2 nlp:break-words nlp:text-xs nlp:text-muted-foreground">{detail}</p>
        </div>
    );
}

function formatPercent(value: number | null): string {
    return value === null || !Number.isFinite(value) ? '—' : `${value.toFixed(1)}%`;
}

function formatBytes(value: number | null): string {
    if (value === null || !Number.isFinite(value)) {
        return '—';
    }

    const gibibytes = value / (1024 ** 3);

    return `${gibibytes >= 10 ? gibibytes.toFixed(1) : gibibytes.toFixed(2)} GiB`;
}

function formatUptime(seconds?: number | null): string | null {
    if (seconds === undefined || seconds === null || !Number.isFinite(seconds) || seconds < 0) {
        return null;
    }

    const days = Math.floor(seconds / 86_400);
    const hours = Math.floor((seconds % 86_400) / 3_600);

    if (days > 0) {
        return `up ${days}d ${hours}h`;
    }

    return `up ${hours}h`;
}
