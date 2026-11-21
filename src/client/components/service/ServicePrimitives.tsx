import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Button } from '@pterodactyl/sdk';
import type { LaunchpadService } from '../../types';

export function ServiceSection({
    title,
    children,
    actions,
}: {
    title: string;
    children: ReactNode;
    actions?: ReactNode;
}) {
    return (
        <section className="nlp:min-w-0 nlp:max-w-full nlp:rounded-xl nlp:border nlp:border-border nlp:bg-card nlp:p-5 nlp:text-card-foreground">
            <div className="nlp:flex nlp:flex-wrap nlp:items-center nlp:justify-between nlp:gap-3">
                <h2 className="nlp:text-base nlp:font-semibold">{title}</h2>
                {actions}
            </div>
            <div className="nlp:mt-4 nlp:min-w-0">{children}</div>
        </section>
    );
}

export function DetailGrid({ children, className = '' }: { children: ReactNode; className?: string }) {
    return <dl className={`nlp:grid nlp:min-w-0 nlp:gap-x-6 nlp:gap-y-3 nlp:sm:grid-cols-2 ${className}`}>{children}</dl>;
}

export function Detail({ term, value }: { term: string; value: ReactNode }) {
    return (
        <div className="nlp:min-w-0">
            <dt className="nlp:text-xs nlp:font-medium nlp:uppercase nlp:tracking-wide nlp:text-muted-foreground">
                {term}
            </dt>
            <dd className="nlp:mt-1 nlp:break-words nlp:text-sm">{value}</dd>
        </div>
    );
}

export function serviceKindLabel(service: Pick<LaunchpadService, 'kind'>): string {
    return service.kind === 'link'
        ? 'External link'
        : service.kind === 'pterodactyl'
            ? 'Pterodactyl server'
            : 'Host agent service';
}

export function CopyRow({ label, value }: { label: string; value: string }) {
    return (
        <div className="nlp:flex nlp:min-w-0 nlp:max-w-full nlp:flex-wrap nlp:items-center nlp:justify-between nlp:gap-3 nlp:rounded-md nlp:border nlp:border-border nlp:bg-sunken/40 nlp:px-3 nlp:py-2">
            <div className="nlp:min-w-0">
                <div className="nlp:text-xs nlp:font-medium nlp:text-muted-foreground">{label}</div>
                <code className="nlp:mt-0.5 nlp:block nlp:break-all nlp:text-sm">{value}</code>
            </div>
            <CopyButton value={value} label={`Copy ${label}`} />
        </div>
    );
}

export function CodeBlock({ label, value }: { label: string; value: string }) {
    return (
        <div className="nlp:min-w-0 nlp:max-w-full nlp:overflow-hidden nlp:rounded-lg nlp:border nlp:border-border">
            <div className="nlp:flex nlp:flex-wrap nlp:items-center nlp:justify-between nlp:gap-2 nlp:border-b nlp:border-border nlp:bg-muted/40 nlp:px-3 nlp:py-2">
                <span className="nlp:text-xs nlp:font-medium">{label}</span>
                <CopyButton value={value} label={`Copy ${label} snippet`} />
            </div>
            <pre className="nlp:min-w-0 nlp:max-w-full nlp:overflow-x-auto nlp:bg-sunken/30 nlp:p-3 nlp:text-xs">
                <code>{value}</code>
            </pre>
        </div>
    );
}

function CopyButton({ value, label }: { value: string; label: string }) {
    const [result, setResult] = useState<'idle' | 'copied' | 'error'>('idle');
    const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

    useEffect(() => () => {
        if (timer.current !== null) {
            clearTimeout(timer.current);
        }
    }, []);

    const copy = async () => {
        try {
            await copyText(value);
            setResult('copied');
        } catch {
            setResult('error');
        }

        if (timer.current !== null) {
            clearTimeout(timer.current);
        }

        timer.current = setTimeout(() => setResult('idle'), 2_000);
    };

    return (
        <Button
            isSecondary
            size="xsmall"
            type="button"
            aria-label={label}
            onClick={() => void copy()}
        >
            {result === 'copied' ? 'Copied' : result === 'error' ? 'Copy failed' : 'Copy'}
        </Button>
    );
}

async function copyText(value: string): Promise<void> {
    if (navigator.clipboard?.writeText) {
        try {
            await navigator.clipboard.writeText(value);
            return;
        } catch {
            // Fall through to the selection-based fallback when the browser
            // exposes the API but refuses it (insecure origin or permissions).
        }
    }

    if (typeof document.execCommand !== 'function') {
        throw new Error('Clipboard access is unavailable.');
    }

    const area = document.createElement('textarea');
    area.value = value;
    area.setAttribute('readonly', '');
    area.style.position = 'fixed';
    area.style.opacity = '0';
    document.body.appendChild(area);

    try {
        area.select();
        if (!document.execCommand('copy')) {
            throw new Error('Clipboard access is unavailable.');
        }
    } finally {
        document.body.removeChild(area);
    }
}
