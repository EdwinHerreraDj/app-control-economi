import { Head } from '@inertiajs/react';
import {
    ArrowDownLeft,
    ArrowUpRight,
    Landmark,
    Pencil,
    Search,
    Trash2,
} from 'lucide-react';
import { useState } from 'react';
import TransactionController from '@/actions/App/Http/Controllers/Finance/TransactionController';
import { CategoryIcon } from '@/components/finance/category-badge';
import { TransactionForm } from '@/components/finance/movement-forms';
import { Button } from '@/components/ui/button';
import {
    Dialog,
    DialogClose,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogTitle,
} from '@/components/ui/dialog';
import { useFormat } from '@/hooks/use-format';
import { quickAction } from '@/lib/actions';
import { cn } from '@/lib/utils';
import { dashboard } from '@/routes';
import { history as moneyHistory } from '@/routes/money';
import type { AccountOption, CategoryOption, Movement } from '@/types/finance';

type Row = {
    id: number;
    kind: string;
    date: string;
    concept: string;
    detail: string | null;
    /** Fecha de la nómina de la que es adelanto. */
    detail_date: string | null;
    account: string | null;
    category: { icon: string; color: string } | null;
    amount: string;
    sign: 1 | -1;
    after: string;
    /** Ingresos y gastos: se editan o borran desde aquí. */
    movement: Movement | null;
};

type Month = {
    month: string;
    start: string;
    in: string;
    out: string;
    end: string;
    rows: Row[];
};

type Props = {
    history: {
        available: string;
        initial: string;
        opening: string;
        started_on: string | null;
        has_older: boolean;
        accounts: { id: number; name: string; initial: string }[];
        months: Month[];
    };
    accounts: AccountOption[];
    categories: CategoryOption[];
    today: string;
};

type Sheet =
    | { type: 'edit'; row: Row & { movement: Movement } }
    | { type: 'delete'; row: Row & { movement: Movement } }
    | null;

function monthName(month: string, locale: string): string {
    const [year, number] = month.split('-').map(Number);

    return new Intl.DateTimeFormat(locale, {
        month: 'long',
        year: 'numeric',
        timeZone: 'UTC',
    }).format(new Date(Date.UTC(year, number - 1, 1)));
}

function day(date: string, locale: string): string {
    const [y, m, d] = date.split('-').map(Number);

    return new Intl.DateTimeFormat(locale, {
        weekday: 'short',
        day: 'numeric',
        month: 'short',
        timeZone: 'UTC',
    }).format(new Date(Date.UTC(y, m - 1, d)));
}

export default function MoneyHistoryPage({
    history,
    accounts,
    categories,
    today,
}: Props) {
    const format = useFormat();
    const locale = format.preferences.number_locale;
    const [sheet, setSheet] = useState<Sheet>(null);
    const currentMonth = today.slice(0, 7);

    return (
        <>
            <Head title="De dónde sale tu dinero" />

            <div className="mx-auto flex w-full max-w-3xl flex-col gap-5 p-4 md:p-6">
                <header>
                    <h1 className="text-2xl font-semibold">
                        ¿De dónde sale tu dinero?
                    </h1>
                    <p className="mt-1 text-sm text-muted-foreground">
                        Tienes para gastar{' '}
                        <strong className="text-foreground tabular-nums">
                            {format.money(history.available)}
                        </strong>
                        . Así se llega a esa cifra: el dinero con el que
                        empezaste, más lo que te ha entrado, menos lo que ha
                        salido, movimiento a movimiento.
                    </p>
                </header>

                <section className="flex items-start gap-3 rounded-2xl bg-info-soft p-4 text-sm text-info">
                    <Search
                        className="mt-0.5 size-5 shrink-0"
                        aria-hidden="true"
                    />
                    <p>
                        ¿No cuadra con tu banco? Busca un movimiento que esté
                        repetido, que falte o que tenga otra fecha. Puedes
                        editarlo o borrarlo aquí mismo.
                    </p>
                </section>

                {history.months.length === 0 && (
                    <p className="rounded-2xl border border-dashed p-6 text-center text-sm text-muted-foreground">
                        Aún no has apuntado ningún movimiento: tu dinero es el
                        que tenías al empezar.
                    </p>
                )}

                {history.months.map((month, index) => {
                    const isCurrent = month.month === currentMonth;
                    const summary = (
                        <dl className="grid grid-cols-2 gap-x-4 gap-y-1 text-sm sm:grid-cols-4">
                            <div>
                                <dt className="text-xs text-muted-foreground">
                                    Empezaste el mes con
                                </dt>
                                <dd className="font-semibold tabular-nums">
                                    {format.money(month.start)}
                                </dd>
                            </div>
                            <div>
                                <dt className="text-xs text-muted-foreground">
                                    Entró
                                </dt>
                                <dd className="font-semibold text-income tabular-nums">
                                    + {format.money(month.in)}
                                </dd>
                            </div>
                            <div>
                                <dt className="text-xs text-muted-foreground">
                                    Salió
                                </dt>
                                <dd className="font-semibold text-expense tabular-nums">
                                    − {format.money(month.out)}
                                </dd>
                            </div>
                            <div>
                                <dt className="text-xs text-muted-foreground">
                                    {isCurrent
                                        ? 'Tienes ahora'
                                        : 'Terminaste con'}
                                </dt>
                                <dd className="font-semibold tabular-nums">
                                    {format.money(month.end)}
                                </dd>
                            </div>
                        </dl>
                    );
                    const rows = (
                        <ul className="divide-y">
                            {month.rows.map((row) => (
                                <HistoryRow
                                    key={`${row.kind}-${row.id}`}
                                    row={row}
                                    locale={locale}
                                    onEdit={(r) =>
                                        setSheet({ type: 'edit', row: r })
                                    }
                                    onDelete={(r) =>
                                        setSheet({ type: 'delete', row: r })
                                    }
                                />
                            ))}
                        </ul>
                    );

                    // Los dos meses más recientes, abiertos; los demás, al
                    // tocarlos.
                    return index < 2 ? (
                        <section
                            key={month.month}
                            className="overflow-hidden rounded-2xl border bg-card shadow-xs"
                            aria-labelledby={`m-${month.month}`}
                        >
                            <header className="space-y-3 border-b bg-muted/40 p-4">
                                <h2
                                    id={`m-${month.month}`}
                                    className="text-lg font-semibold first-letter:uppercase"
                                >
                                    {monthName(month.month, locale)}
                                </h2>
                                {summary}
                            </header>
                            {rows}
                        </section>
                    ) : (
                        <details
                            key={month.month}
                            className="overflow-hidden rounded-2xl border bg-card shadow-xs"
                        >
                            <summary className="cursor-pointer space-y-3 bg-muted/40 p-4">
                                <span className="text-lg font-semibold first-letter:uppercase">
                                    {monthName(month.month, locale)}
                                </span>
                                {summary}
                            </summary>
                            {rows}
                        </details>
                    );
                })}

                {/* El punto de partida: con lo que empezaste. */}
                <section className="flex items-start gap-3 rounded-2xl border bg-card p-4 shadow-xs">
                    <span className="flex size-9 shrink-0 items-center justify-center rounded-xl bg-primary/10 text-primary">
                        <Landmark className="size-5" aria-hidden="true" />
                    </span>
                    <div className="min-w-0 flex-1 text-sm">
                        <h2 className="font-semibold">
                            {history.has_older
                                ? 'Lo que tenías antes de estos meses'
                                : 'El dinero con el que empezaste'}
                        </h2>
                        <p className="text-muted-foreground">
                            {history.has_older
                                ? 'Incluye lo que tenías al empezar y todo lo de los meses anteriores.'
                                : history.accounts
                                      .map(
                                          (account) =>
                                              `${account.name}: ${format.money(account.initial)}`,
                                      )
                                      .join(' · ')}
                            {!history.has_older &&
                                history.started_on &&
                                ` (al empezar a usar la app, el ${format.day(history.started_on)})`}
                        </p>
                    </div>
                    <p className="font-semibold tabular-nums">
                        {format.money(history.opening)}
                    </p>
                </section>
            </div>

            <Dialog
                open={sheet !== null}
                onOpenChange={(open) => !open && setSheet(null)}
            >
                <DialogContent>
                    {sheet?.type === 'edit' && (
                        <TransactionForm
                            kind={
                                sheet.row.movement.kind === 'income'
                                    ? 'income'
                                    : 'expense'
                            }
                            movement={sheet.row.movement}
                            accounts={accounts}
                            categories={categories}
                            today={today}
                            onDone={() => setSheet(null)}
                        />
                    )}
                    {sheet?.type === 'delete' && (
                        <>
                            <DialogTitle>
                                ¿Borrar «{sheet.row.concept}» del{' '}
                                {day(sheet.row.date, locale)}?
                            </DialogTitle>
                            <DialogDescription>
                                {sheet.row.sign > 0
                                    ? 'Dejará de sumarse a tu dinero.'
                                    : 'Dejará de restarse de tu dinero.'}{' '}
                                Si es un adelanto, su importe vuelve a lo que te
                                falta por cobrar de tu nómina; si es un cobro o
                                pago habitual, vuelve a estar pendiente.
                            </DialogDescription>
                            <DialogFooter className="gap-2">
                                <DialogClose asChild>
                                    <Button variant="secondary">
                                        Cancelar
                                    </Button>
                                </DialogClose>
                                <Button
                                    variant="destructive"
                                    onClick={() => {
                                        quickAction(
                                            TransactionController.destroy.url(
                                                sheet.row.id,
                                            ),
                                            'delete',
                                        );
                                        setSheet(null);
                                    }}
                                >
                                    Borrar
                                </Button>
                            </DialogFooter>
                        </>
                    )}
                </DialogContent>
            </Dialog>
        </>
    );
}

function HistoryRow({
    row,
    locale,
    onEdit,
    onDelete,
}: {
    row: Row;
    locale: string;
    onEdit: (row: Row & { movement: Movement }) => void;
    onDelete: (row: Row & { movement: Movement }) => void;
}) {
    const format = useFormat();
    const incoming = row.sign > 0;
    const movement = row.movement;

    // En dos líneas para que se lea bien en el móvil: qué y cuánto arriba;
    // cuándo, de qué y lo que quedaba después, debajo.
    const detail = [
        day(row.date, locale),
        row.detail
            ? row.detail_date
                ? `${row.detail} del ${shortDay(row.detail_date, locale)}`
                : row.detail
            : null,
        row.account,
    ]
        .filter(Boolean)
        .join(' · ');

    return (
        <li className="py-3 pr-3 pl-4 text-sm">
            <div className="flex items-start gap-3">
                {row.category ? (
                    <CategoryIcon
                        icon={row.category.icon}
                        color={row.category.color}
                    />
                ) : (
                    <span
                        className={cn(
                            'flex size-9 shrink-0 items-center justify-center rounded-xl',
                            incoming
                                ? 'bg-income-soft text-income'
                                : 'bg-expense-soft text-expense',
                        )}
                        aria-hidden="true"
                    >
                        {incoming ? (
                            <ArrowDownLeft className="size-4.5" />
                        ) : (
                            <ArrowUpRight className="size-4.5" />
                        )}
                    </span>
                )}
                <div className="min-w-0 flex-1">
                    <div className="flex items-baseline justify-between gap-3">
                        <p className="min-w-0 font-medium break-words">
                            {row.concept}
                        </p>
                        <p
                            className={cn(
                                'shrink-0 font-semibold tabular-nums',
                                incoming ? 'text-income' : 'text-expense',
                            )}
                        >
                            {incoming ? '+' : '−'} {format.money(row.amount)}
                        </p>
                    </div>
                    <div className="flex items-baseline justify-between gap-3 text-xs text-muted-foreground">
                        <p className="min-w-0 first-letter:uppercase">
                            {detail}
                        </p>
                        <p className="shrink-0 tabular-nums">
                            Te quedaban {format.money(row.after)}
                        </p>
                    </div>
                    {movement && (
                        <div className="mt-1 flex justify-end gap-1">
                            <Button
                                variant="ghost"
                                size="sm"
                                className="h-8 px-2 text-muted-foreground"
                                aria-label={`Editar ${row.concept}`}
                                onClick={() => onEdit({ ...row, movement })}
                            >
                                <Pencil aria-hidden="true" />
                                Editar
                            </Button>
                            <Button
                                variant="ghost"
                                size="sm"
                                className="h-8 px-2 text-muted-foreground"
                                aria-label={`Borrar ${row.concept}`}
                                onClick={() => onDelete({ ...row, movement })}
                            >
                                <Trash2 aria-hidden="true" />
                                Borrar
                            </Button>
                        </div>
                    )}
                </div>
            </div>
        </li>
    );
}

function shortDay(date: string, locale: string): string {
    const [y, m, d] = date.split('-').map(Number);

    return new Intl.DateTimeFormat(locale, {
        day: 'numeric',
        month: 'short',
        timeZone: 'UTC',
    }).format(new Date(Date.UTC(y, m - 1, d)));
}

MoneyHistoryPage.layout = {
    breadcrumbs: [
        { title: 'Inicio', href: dashboard() },
        { title: 'De dónde sale tu dinero', href: moneyHistory() },
    ],
};
