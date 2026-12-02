import { Head, Link } from '@inertiajs/react';
import {
    AlertCircle,
    ArrowRight,
    CircleCheck,
    HandCoins,
    Info,
    ListOrdered,
    PiggyBank,
    RotateCcw,
    Sparkles,
} from 'lucide-react';
import { useState } from 'react';
import TransactionController from '@/actions/App/Http/Controllers/Finance/TransactionController';
import { CategoryIcon } from '@/components/finance/category-badge';
import { MascotCompanion } from '@/components/mascot/mascot-companion';
import { PendingSyncNotice } from '@/components/offline/pending-sync-notice';
import {
    ConfirmPendingSheet,
    DebtPaymentSheet,
} from '@/components/payments/pay-sheets';
import type {
    InstallmentItem,
    PendingItem,
} from '@/components/payments/pay-sheets';
import { QuickButtons } from '@/components/quick/quick-add';
import { openQuick } from '@/components/quick/quick-store';
import { Button } from '@/components/ui/button';
import { useFormat } from '@/hooks/use-format';
import { quickAction } from '@/lib/actions';
import { cn } from '@/lib/utils';
import { fromMinor, toMinor } from '@/offline/money';
import { dashboard } from '@/routes';
import { history as moneyHistory } from '@/routes/money';
import { index as monthsIndex } from '@/routes/months';
import { index as paymentsIndex } from '@/routes/payments';
import { show as setupShow } from '@/routes/setup';
import type { MascotCompanionData } from '@/types/branding';

type Upcoming = PendingItem & {
    category: { name: string; icon: string; color: string } | null;
    recurring: boolean;
    /** Lo ya cobrado o pagado de ello (un adelanto de la nómina). */
    parts_paid?: string | null;
};

/** Algo que queda por pagar este mes: un pago fijo o una cuota. */
type BalanceItem =
    | (Upcoming & { type: 'payment' })
    | {
          type: 'installment';
          id: number;
          concept: string;
          amount: string;
          date: string | null;
          overdue: boolean;
      };

type MonthBalance = {
    month: string;
    until: string;
    available: string;
    to_collect: string;
    incomes: Upcoming[];
    previous: { total: string; items: BalanceItem[] };
    current: { total: string; items: BalanceItem[] };
    left: string;
};

type Props = {
    overview: {
        available: string;
        saved: string;
        has_savings_account: boolean;
        accounts: {
            id: number;
            name: string;
            type: string;
            savings: boolean;
            balance: string;
        }[];
        month: {
            month: string;
            received: string;
            spent: string;
            debt_paid: string;
        };
        upcoming: {
            payments: Upcoming[];
            incomes: Upcoming[];
            installments: InstallmentItem[];
        };
        debts: { owed: string; count: number };
        month_balance: MonthBalance;
        until_payday: {
            until: string;
            payments: string;
            installments: string;
            to_pay: string;
            incomes: string;
            left: string;
        } | null;
        next_cycle: {
            start: string;
            end: string;
            payday: string | null;
            income: string | null;
            in_progress: boolean;
            /** Lo ya cobrado (por adelantado) de los ingresos del periodo. */
            collected: string;
            collected_items: {
                concept: string;
                amount: string;
                /** Día en que llegó el dinero. */
                date: string;
                /** Día en que estaba previsto (la nómina del 1 de enero). */
                planned_on: string;
                /** Es un adelanto de un cobro que aún no ha llegado entero. */
                part: boolean;
            }[];
            /** Lo que falta por cobrar del periodo, uno a uno. */
            income_items: {
                id: number;
                concept: string;
                amount: string;
                date: string;
            }[];
            /** Cobros habituales quitados del periodo: no cuentan. */
            omitted_incomes: {
                id: number;
                concept: string;
                amount: string;
                date: string;
            }[];
            payments: string;
            installments: string;
            total: string;
            incomes: string;
            free: string;
            items: {
                key: string;
                type: 'payment' | 'installment';
                concept: string;
                amount: string;
                date: string | null;
                category: { icon: string; color: string } | null;
            }[];
        };
        month_outlook: {
            spent: string;
            debt_paid: string;
            pending_payments: string;
            pending_installments: string;
            total: string;
        };
        end_of_month: {
            expected_in: string;
            expected_out: string;
            estimate: string;
            until: string;
        };
    };
    notices: { tone: 'warning' | 'info'; text: string }[];
    mascot: MascotCompanionData | null;
    needsSetup: boolean;
    firstName: string;
    today: string;
    interestCategoryId: number | null;
};

function Card({
    className,
    children,
}: {
    className?: string;
    children: React.ReactNode;
}) {
    return (
        <section
            className={cn(
                'rounded-2xl border bg-card p-5 shadow-xs',
                className,
            )}
        >
            {children}
        </section>
    );
}

function shortDate(date: string, locale: string): string {
    const [y, m, d] = date.split('-').map(Number);

    return new Intl.DateTimeFormat(locale, {
        day: 'numeric',
        month: 'long',
        timeZone: 'UTC',
    }).format(new Date(Date.UTC(y, m - 1, d)));
}

/** Mes anterior al dado («2026-12» → «2026-11»). */
function previousMonth(month: string): string {
    const [year, number] = month.split('-').map(Number);
    const date = new Date(Date.UTC(year, number - 2, 1));

    return date.toISOString().slice(0, 7);
}

/**
 * Lista de pagos o cobros pendientes con su botón para marcarlos. Muestra
 * los primeros y el resto al pedirlo.
 */
function BalanceList({
    items,
    kind,
    locale,
    onPay,
    onCollect,
    onInstallment,
}: {
    items: (BalanceItem | (Upcoming & { type: 'income' }))[];
    kind: 'pay' | 'collect';
    locale: string;
    onPay: (item: PendingItem) => void;
    onCollect: (item: PendingItem) => void;
    onInstallment: (item: InstallmentItem) => void;
}) {
    const format = useFormat();
    const [open, setOpen] = useState(false);
    const shown = open ? items : items.slice(0, 4);

    return (
        <>
            <ul className="mt-1 divide-y rounded-xl border">
                {shown.map((item) => (
                    <li
                        key={`${item.type}-${item.id}-${item.date ?? 'mes'}`}
                        className="flex flex-wrap items-center gap-x-3 gap-y-1.5 px-3 py-2.5 text-sm"
                    >
                        {/* En el móvil, el texto ocupa la fila entera y el
                            importe y el botón pasan debajo. */}
                        <div className="min-w-0 flex-1 basis-full sm:basis-0">
                            <p className="truncate font-medium">
                                {item.concept}
                            </p>
                            <p
                                className={cn(
                                    'text-xs first-letter:uppercase',
                                    item.overdue
                                        ? 'text-warning'
                                        : 'text-muted-foreground',
                                )}
                            >
                                {item.type === 'installment' ? 'Cuota · ' : ''}
                                {item.date
                                    ? item.overdue
                                        ? `pendiente desde el ${shortDate(item.date, locale)}`
                                        : `el ${shortDate(item.date, locale)}`
                                    : 'este mes'}
                                {'parts_paid' in item && item.parts_paid
                                    ? ` · ya has ${kind === 'collect' ? 'cobrado' : 'pagado'} ${format.money(item.parts_paid)}`
                                    : ''}
                            </p>
                        </div>
                        <span
                            className={cn(
                                'ml-auto font-semibold tabular-nums',
                                kind === 'collect' && 'text-income',
                            )}
                        >
                            {kind === 'collect' ? '+ ' : ''}
                            {format.money(item.amount)}
                        </span>
                        <Button
                            size="sm"
                            variant="outline"
                            className="h-8"
                            onClick={() => {
                                if (item.type === 'installment') {
                                    onInstallment({
                                        ...item,
                                        date: item.date ?? '',
                                    });
                                } else if (kind === 'collect') {
                                    onCollect(item);
                                } else {
                                    onPay(item);
                                }
                            }}
                        >
                            {item.type === 'installment'
                                ? 'Pagué la cuota'
                                : kind === 'collect'
                                  ? 'Ya lo cobré'
                                  : 'Ya lo pagué'}
                        </Button>
                    </li>
                ))}
            </ul>
            {items.length > 4 && (
                <Button
                    variant="ghost"
                    size="sm"
                    className="w-full"
                    onClick={() => setOpen((value) => !value)}
                >
                    {open ? 'Ver menos' : `Ver los ${items.length}`}
                </Button>
            )}
        </>
    );
}

/**
 * ¿Te alcanza este mes? Lo que tienes, más lo que te falta por cobrar (la
 * nómina, o lo que queda de ella tras un adelanto), menos lo que queda por
 * pagar: lo atrasado del mes anterior aparte de lo de este mes.
 */
function MonthBalanceCard({
    balance,
    locale,
    onPay,
    onCollect,
    onInstallment,
}: {
    balance: MonthBalance;
    locale: string;
    onPay: (item: PendingItem) => void;
    onCollect: (item: PendingItem) => void;
    onInstallment: (item: InstallmentItem) => void;
}) {
    const format = useFormat();
    const decimals = format.preferences.currency_decimals ?? 2;
    const leftMinor = toMinor(balance.left, decimals);
    const enough = leftMinor >= 0;
    const month = monthName(balance.month, locale);
    const prev = balance.previous.items;
    // «De noviembre» si todo lo atrasado es del mes anterior; si viene de
    // más atrás, «de meses anteriores».
    const prevMonth = previousMonth(balance.month);
    const prevLabel = prev.every((item) => item.date?.slice(0, 7) === prevMonth)
        ? `de ${monthName(prevMonth, locale)}`
        : 'de meses anteriores';
    const lists = { locale, onPay, onCollect, onInstallment };
    const row = 'flex justify-between gap-3';

    return (
        <Card>
            <h2 className="font-semibold">¿Te alcanza para {month}?</h2>

            <div
                role="status"
                className={cn(
                    'mt-3 flex items-start gap-3 rounded-2xl p-3.5 text-sm font-medium',
                    enough
                        ? 'bg-income-soft text-income'
                        : 'bg-warning-soft text-warning',
                )}
            >
                {enough ? (
                    <CircleCheck
                        className="mt-0.5 size-5 shrink-0"
                        aria-hidden="true"
                    />
                ) : (
                    <AlertCircle
                        className="mt-0.5 size-5 shrink-0"
                        aria-hidden="true"
                    />
                )}
                <p>
                    {enough
                        ? `Sí. Con lo que tienes y lo que te falta por cobrar pagas todo lo de ${month}${prev.length > 0 ? ` y lo pendiente ${prevLabel}` : ''}, y te quedarían ${format.money(balance.left)}.`
                        : `Con lo que tienes y lo que te falta por cobrar te faltarían ${format.money(balance.left.replace('-', ''))} para pagar todo lo de ${month}${prev.length > 0 ? ` y lo pendiente ${prevLabel}` : ''}.`}
                </p>
            </div>

            <dl className="mt-4 grid gap-3 text-sm">
                <div className={row}>
                    <dt>Tienes ahora</dt>
                    <dd className="font-semibold tabular-nums">
                        {format.money(balance.available)}
                    </dd>
                </div>

                {balance.incomes.length > 0 && (
                    <div>
                        <div className={row}>
                            <dt>Te falta por cobrar</dt>
                            <dd className="font-semibold text-income tabular-nums">
                                + {format.money(balance.to_collect)}
                            </dd>
                        </div>
                        <BalanceList
                            items={balance.incomes.map((item) => ({
                                ...item,
                                type: 'income' as const,
                            }))}
                            kind="collect"
                            {...lists}
                        />
                    </div>
                )}

                {prev.length > 0 && (
                    <div>
                        <div className={row}>
                            <dt className="text-warning">
                                Te queda por pagar {prevLabel}
                            </dt>
                            <dd className="font-semibold text-warning tabular-nums">
                                − {format.money(balance.previous.total)}
                            </dd>
                        </div>
                        <BalanceList items={prev} kind="pay" {...lists} />
                    </div>
                )}

                <div>
                    <div className={row}>
                        <dt>Te queda por pagar de {month}</dt>
                        <dd className="font-semibold text-expense tabular-nums">
                            − {format.money(balance.current.total)}
                        </dd>
                    </div>
                    {balance.current.items.length > 0 ? (
                        <BalanceList
                            items={balance.current.items}
                            kind="pay"
                            {...lists}
                        />
                    ) : (
                        <p className="mt-1 text-xs text-muted-foreground">
                            No te quedan pagos fijos ni cuotas este mes.
                        </p>
                    )}
                </div>

                <div
                    className={cn(
                        row,
                        'rounded-xl px-3 py-2.5',
                        enough ? 'bg-income-soft' : 'bg-warning-soft',
                    )}
                >
                    <dt className="font-medium">
                        {enough ? 'Te quedarían' : 'Te faltarían'}
                    </dt>
                    <dd
                        className={cn(
                            'text-lg font-semibold tabular-nums',
                            enough ? 'text-income' : 'text-warning',
                        )}
                    >
                        {format.money(balance.left.replace('-', ''))}
                    </dd>
                </div>
            </dl>
            <p className="mt-2 text-xs text-muted-foreground">
                Es una previsión: cuenta tus pagos fijos y cuotas pendientes;
                los gastos sueltos que hagas se irán restando de lo que tienes.
            </p>
        </Card>
    );
}

/**
 * «Hasta que te entren tus ingresos»: lo que aún hay que pagar con el dinero de hoy
 * antes de cobrar, y lo que quedaría. Es una previsión.
 */
function UntilPaydayCard({
    until,
    income,
    payday,
    locale,
}: {
    until: NonNullable<Props['overview']['until_payday']>;
    income: string | null;
    payday: string | null;
    locale: string;
}) {
    const format = useFormat();
    const left = Number(until.left);

    return (
        <Card>
            <h2 className="text-sm font-medium text-muted-foreground">
                {payday && income
                    ? `Hasta que te entren tus ingresos (el ${shortDate(payday, locale)})`
                    : `Hasta el ${shortDate(until.until, locale)}`}
            </h2>
            <p className="mt-1 text-sm">
                Aún te toca pagar{' '}
                <span className="font-semibold text-expense tabular-nums">
                    {format.money(until.to_pay)}
                </span>
                {Number(until.installments) > 0 &&
                    ` (${format.money(until.installments)} son cuotas de deudas)`}
                .
            </p>
            <div
                className={cn(
                    'mt-3 rounded-xl px-3 py-2.5',
                    left >= 0 ? 'bg-income-soft' : 'bg-warning-soft',
                )}
            >
                <p className="text-sm text-muted-foreground">
                    {left >= 0
                        ? 'Con lo que tienes ahora te quedarían'
                        : 'Con lo que tienes ahora te faltarían'}
                </p>
                <p
                    className={cn(
                        'text-2xl font-semibold tabular-nums',
                        left >= 0 ? 'text-income' : 'text-warning',
                    )}
                >
                    {format.money(until.left.replace('-', ''))}
                </p>
            </div>
            <p className="mt-2 text-xs text-muted-foreground">
                Es una previsión: cuenta tus pagos fijos y cuotas pendientes
                hasta entonces, no los gastos sueltos.
            </p>
        </Card>
    );
}

/** El día anterior a una fecha («2027-01-01» → «2026-12-31»). */
function dayBefore(date: string): string {
    const [y, m, d] = date.split('-').map(Number);

    return new Date(Date.UTC(y, m - 1, d - 1)).toISOString().slice(0, 10);
}

/**
 * Lo que tendrán que cubrir tus próximos ingresos fijos (nómina, negocio,
 * servicios…): pagos fijos y cuotas de deudas. Si llegan a principios de
 * mes, cubren el mes entero desde el día 1.
 *
 * La cuenta se enseña paso a paso para que cada cifra se entienda:
 *   lo que te quede el último día antes de empezar ese mes
 * + lo que falta por cobrar de ese mes (lo adelantado ya está en lo primero)
 * − sus pagos fijos y cuotas
 * = lo que sobraría o faltaría.
 */
function NextMonthCard({
    next,
    locale,
    carryOver,
}: {
    next: Props['overview']['next_cycle'];
    locale: string;
    /** Lo que quedaría del dinero de hoy al llegar tus ingresos. */
    carryOver: string | null;
}) {
    const format = useFormat();
    const [open, setOpen] = useState(false);
    const shown = open ? next.items : next.items.slice(0, 4);
    const month = monthName(next.start.slice(0, 7), locale);
    const lastDay = shortDate(dayBefore(next.start), locale);

    // Todo en céntimos enteros, sin decimales flotantes.
    const decimals = format.preferences.currency_decimals ?? 2;
    const hasRule = next.payday !== null;
    const carryMinor = carryOver !== null ? toMinor(carryOver, decimals) : null;
    const pendingMinor = toMinor(next.incomes, decimals);
    const collectedMinor = toMinor(next.collected, decimals);
    const paymentsMinor = toMinor(next.payments, decimals);
    const installmentsMinor = toMinor(next.installments, decimals);
    const totalMinor = toMinor(next.total, decimals);
    const resultMinor = (carryMinor ?? 0) + pendingMinor - totalMinor;
    const ok = resultMinor >= 0;
    const money = (minor: number) =>
        format.money(fromMinor(Math.abs(minor), decimals) as `${number}`);
    const signed = (minor: number) =>
        `${minor < 0 ? '−' : '+'} ${money(minor)}`;
    const noIncome =
        hasRule &&
        pendingMinor === 0 &&
        collectedMinor === 0 &&
        next.omitted_incomes.length === 0;

    // Por qué sale así, en una frase.
    const verdict = ok
        ? `Te llega para los pagos de ${month}: al final te sobrarían ${money(resultMinor)}.`
        : `No te llega para los pagos de ${month}: te faltarían ${money(resultMinor)}.`;
    const reason =
        carryMinor !== null && carryMinor < 0
            ? ` Parte viene de antes: el ${lastDay} ya te faltarán ${money(carryMinor)} de lo que te queda por pagar hasta entonces.`
            : '';

    return (
        <Card>
            <h2 className="font-semibold first-letter:uppercase">
                {hasRule ? `${month}: ¿te alcanzará?` : `${month}`}
            </h2>
            <p className="mt-0.5 text-xs text-muted-foreground">
                {next.payday
                    ? `Del ${shortDate(next.start, locale)} al ${shortDate(next.end, locale)} · tus ingresos llegan el ${shortDate(next.payday, locale)}`
                    : 'Apunta tus ingresos fijos en Mis pagos y la previsión se hará según el día en que cobras.'}
            </p>

            {hasRule ? (
                <div
                    role="status"
                    className={cn(
                        'mt-3 flex items-start gap-3 rounded-2xl p-3.5 text-sm font-medium',
                        ok
                            ? 'bg-income-soft text-income'
                            : 'bg-warning-soft text-warning',
                    )}
                >
                    {ok ? (
                        <CircleCheck
                            className="mt-0.5 size-5 shrink-0"
                            aria-hidden="true"
                        />
                    ) : (
                        <AlertCircle
                            className="mt-0.5 size-5 shrink-0"
                            aria-hidden="true"
                        />
                    )}
                    <p>
                        {verdict}
                        {reason}
                    </p>
                </div>
            ) : (
                <p className="mt-3 rounded-2xl bg-info-soft p-3.5 text-sm font-medium text-info">
                    Si apuntas tus ingresos fijos (nómina, negocio, servicios…)
                    en{' '}
                    <Link
                        href={paymentsIndex()}
                        className="underline underline-offset-4"
                    >
                        Mis pagos
                    </Link>
                    , te diremos si te alcanza para tus pagos y cuotas.
                </p>
            )}

            {/* Una nómina quitada sin querer no cuenta: se avisa. */}
            {next.omitted_incomes.map((income) => (
                <div
                    key={income.id}
                    className="mt-3 rounded-2xl border border-warning/40 bg-warning-soft p-3.5 text-sm"
                >
                    <p className="font-medium text-warning">
                        {`Tu ${income.concept} del ${shortDate(income.date, locale)} (${format.money(income.amount)}) está quitada de ${month}, así que no se cuenta.`}
                    </p>
                    <Button
                        size="sm"
                        variant="outline"
                        className="mt-2"
                        onClick={() =>
                            quickAction(
                                TransactionController.restore.url(income.id),
                            )
                        }
                    >
                        <RotateCcw aria-hidden="true" />
                        Volver a ponerla
                    </Button>
                </div>
            ))}

            {noIncome && (
                <p className="mt-3 rounded-2xl bg-warning-soft p-3.5 text-sm font-medium text-warning">
                    {`No hay ningún ingreso previsto para ${month}. Revisa tus ingresos fijos en `}
                    <Link
                        href={paymentsIndex()}
                        className="underline underline-offset-4"
                    >
                        Mis pagos
                    </Link>
                    .
                </p>
            )}

            <h3 className="mt-4 text-sm font-medium text-muted-foreground">
                Cómo sale la cuenta
            </h3>
            <dl className="mt-2 grid gap-3 text-sm">
                {carryMinor !== null && (
                    <div>
                        <div className="flex justify-between gap-3">
                            <dt className="font-medium">
                                {carryMinor >= 0
                                    ? `Lo que te quedará el ${lastDay}`
                                    : `Lo que te faltará el ${lastDay}`}
                            </dt>
                            <dd
                                className={cn(
                                    'font-semibold tabular-nums',
                                    carryMinor >= 0
                                        ? 'text-income'
                                        : 'text-warning',
                                )}
                            >
                                {signed(carryMinor)}
                            </dd>
                        </div>
                        <p className="mt-0.5 text-xs text-muted-foreground">
                            Lo que tienes hoy, más lo que te falta por cobrar y
                            menos lo que te queda por pagar hasta esa fecha.
                        </p>
                    </div>
                )}

                <div>
                    <div className="flex justify-between gap-3">
                        <dt className="font-medium">
                            {`Te falta por cobrar de ${month}`}
                        </dt>
                        <dd className="font-semibold text-income tabular-nums">
                            {signed(pendingMinor)}
                        </dd>
                    </div>
                    {next.income_items.length > 0 && (
                        <ul className="mt-0.5 text-xs text-muted-foreground">
                            {next.income_items.map((income) => (
                                <li
                                    key={income.id}
                                    className="flex justify-between gap-3"
                                >
                                    <span>
                                        {`${income.concept} · ${shortDate(income.date, locale)}`}
                                    </span>
                                    <span className="tabular-nums">
                                        {format.money(income.amount)}
                                    </span>
                                </li>
                            ))}
                        </ul>
                    )}
                </div>

                {next.collected_items.length > 0 && (
                    <div className="rounded-xl bg-muted/60 px-3 py-2">
                        <div className="flex justify-between gap-3">
                            <dt className="font-medium">
                                {`Ya cobrado de ${month}`}
                            </dt>
                            <dd className="font-semibold text-muted-foreground tabular-nums">
                                {money(collectedMinor)}
                            </dd>
                        </div>
                        <ul className="mt-0.5 text-xs text-muted-foreground">
                            {next.collected_items.map((income, index) => (
                                <li
                                    key={`${income.planned_on}-${index}`}
                                    className="flex justify-between gap-3"
                                >
                                    <span>
                                        {`${income.part ? 'Adelanto de tu' : ''} ${income.concept} del ${shortDate(income.planned_on, locale)}, cobrado el ${shortDate(income.date, locale)}`.trim()}
                                    </span>
                                    <span className="tabular-nums">
                                        {format.money(income.amount)}
                                    </span>
                                </li>
                            ))}
                        </ul>
                        <p className="mt-1 text-xs text-muted-foreground">
                            No se suma otra vez: ya está en lo que tienes hoy.
                        </p>
                    </div>
                )}

                <div className="flex justify-between gap-3">
                    <dt className="font-medium">{`Pagos fijos de ${month}`}</dt>
                    <dd className="font-semibold text-expense tabular-nums">
                        {signed(-paymentsMinor)}
                    </dd>
                </div>
                {installmentsMinor > 0 && (
                    <div className="flex justify-between gap-3">
                        <dt className="font-medium">Cuotas de deudas</dt>
                        <dd className="font-semibold text-expense tabular-nums">
                            {signed(-installmentsMinor)}
                        </dd>
                    </div>
                )}

                <div
                    className={cn(
                        'flex justify-between gap-3 rounded-xl px-3 py-2',
                        ok ? 'bg-income-soft' : 'bg-warning-soft',
                    )}
                >
                    <dt className="font-medium">
                        {ok ? 'Te sobrarían' : 'Te faltarían'}
                    </dt>
                    <dd
                        className={cn(
                            'font-semibold tabular-nums',
                            ok ? 'text-income' : 'text-warning',
                        )}
                    >
                        {money(resultMinor)}
                    </dd>
                </div>
            </dl>

            {next.items.length === 0 ? (
                <p className="mt-3 text-sm text-muted-foreground">
                    No tienes pagos fijos ni cuotas apuntados para ese mes.{' '}
                    <Link
                        href={paymentsIndex()}
                        className="text-primary underline-offset-4 hover:underline"
                    >
                        Apúntalos en Mis pagos
                    </Link>
                    .
                </p>
            ) : (
                <>
                    <h3 className="mt-4 text-sm font-medium text-muted-foreground">
                        {`Los pagos de ${month} que suman ${money(totalMinor)}`}
                    </h3>
                    <ul className="mt-1 divide-y border-t">
                        {shown.map((item) => (
                            <li
                                key={item.key}
                                className="flex items-center gap-3 py-2.5 text-sm"
                            >
                                {item.category ? (
                                    <CategoryIcon
                                        icon={item.category.icon}
                                        color={item.category.color}
                                    />
                                ) : (
                                    <span
                                        className="flex size-9 shrink-0 items-center justify-center rounded-xl bg-savings-soft text-savings"
                                        aria-hidden="true"
                                    >
                                        <HandCoins className="size-4.5" />
                                    </span>
                                )}
                                <div className="min-w-0 flex-1">
                                    <p className="truncate font-medium">
                                        {item.concept}
                                    </p>
                                    <p className="text-xs text-muted-foreground first-letter:uppercase">
                                        {item.type === 'installment'
                                            ? 'Cuota · '
                                            : ''}
                                        {item.date
                                            ? format.day(item.date)
                                            : 'sin día fijo'}
                                    </p>
                                </div>
                                <span className="font-semibold tabular-nums">
                                    {format.money(item.amount)}
                                </span>
                            </li>
                        ))}
                    </ul>
                    {next.items.length > 4 && (
                        <Button
                            variant="ghost"
                            size="sm"
                            className="mt-1 w-full"
                            onClick={() => setOpen((value) => !value)}
                        >
                            {open
                                ? 'Ver menos'
                                : `Ver los ${next.items.length} pagos`}
                        </Button>
                    )}
                    <p className="mt-2 text-xs text-muted-foreground">
                        Si alguno ya no lo pagas o el importe no es el de ahora,
                        cámbialo en{' '}
                        <Link
                            href={paymentsIndex()}
                            className="text-primary underline-offset-4 hover:underline"
                        >
                            Mis pagos
                        </Link>
                        .
                    </p>
                </>
            )}
            <p className="mt-2 text-xs text-muted-foreground">
                Es una previsión con tus pagos fijos y tus deudas: aún no ha
                salido nada de tu dinero.
            </p>
        </Card>
    );
}

function monthName(month: string, locale: string): string {
    const [year, number] = month.split('-').map(Number);

    return new Intl.DateTimeFormat(locale, {
        month: 'long',
        timeZone: 'UTC',
    }).format(new Date(Date.UTC(year, number - 1, 1)));
}

export default function Dashboard({
    overview,
    notices,
    mascot,
    needsSetup,
    firstName,
    today,
    interestCategoryId,
}: Props) {
    const format = useFormat();
    const locale = format.preferences.number_locale;
    const [paying, setPaying] = useState<PendingItem | null>(null);
    const [collecting, setCollecting] = useState<PendingItem | null>(null);
    const [installment, setInstallment] = useState<InstallmentItem | null>(
        null,
    );

    const { month, debts } = overview;
    const spendable = overview.accounts.filter((a) => !a.savings);
    const negative = Number(overview.available) < 0;
    const monthLabel = monthName(month.month, locale);

    return (
        <>
            <Head title="Inicio" />

            <div className="mx-auto flex w-full max-w-3xl flex-col gap-5 p-4 md:p-6">
                <header>
                    <p className="text-sm text-muted-foreground">
                        Hola, {firstName}
                    </p>
                    <h1 className="text-2xl font-semibold">Tu dinero</h1>
                </header>

                {/* La mascota acompaña desde arriba, junto al saludo. */}
                {mascot && <MascotCompanion mascot={mascot} />}

                <PendingSyncNotice />

                {needsSetup && (
                    <Card className="border-primary/40 bg-primary/5">
                        <div className="flex items-start gap-3">
                            <Sparkles
                                className="mt-0.5 size-5 shrink-0 text-primary"
                                aria-hidden="true"
                            />
                            <div className="flex-1">
                                <h2 className="font-semibold">
                                    Cuéntanos un poco de tu dinero
                                </h2>
                                <p className="mt-1 text-sm text-muted-foreground">
                                    Cuatro preguntas rápidas (cuánto tienes,
                                    cuánto cobras, qué pagas y si debes algo).
                                    Puedes saltarte las que quieras.
                                </p>
                                <Button asChild className="mt-3">
                                    <Link href={setupShow()}>Empezar</Link>
                                </Button>
                            </div>
                        </div>
                    </Card>
                )}

                {/* 1. ¿Cuánto dinero tengo ahora? ¿De dónde sale? */}
                <section className="rounded-3xl bg-linear-to-br from-hero-from to-hero-to p-6 text-white shadow-lg shadow-primary/20">
                    <h2 className="text-sm font-medium text-white/80">
                        Tienes para gastar
                    </h2>
                    <p className="mt-1 text-4xl font-semibold tracking-tight tabular-nums sm:text-5xl">
                        {format.money(overview.available)}
                    </p>
                    {spendable.length > 1 && (
                        <p className="mt-2 text-sm text-white/80">
                            {spendable
                                .map(
                                    (a) =>
                                        `${a.name}: ${format.money(a.balance)}`,
                                )
                                .join(' · ')}
                        </p>
                    )}
                    {negative && (
                        <p className="mt-2 inline-flex rounded-full bg-white/15 px-3 py-1 text-sm">
                            Estás en números rojos: has gastado más de lo que
                            tenías apuntado.
                        </p>
                    )}

                    <div className="mt-5 grid gap-2">
                        <Link
                            href={moneyHistory()}
                            className="flex w-full items-center gap-3 rounded-2xl bg-white/15 p-3 text-left text-sm backdrop-blur hover:bg-white/25 focus-visible:ring-2 focus-visible:ring-white focus-visible:outline-none"
                        >
                            <ListOrdered
                                className="size-5 shrink-0"
                                aria-hidden="true"
                            />
                            <span className="flex-1">
                                ¿De dónde sale este dinero?
                            </span>
                            <ArrowRight className="size-4" aria-hidden="true" />
                        </Link>
                        <button
                            type="button"
                            onClick={() => openQuick('savings')}
                            className="flex w-full items-center gap-3 rounded-2xl bg-white/15 p-3 text-left backdrop-blur hover:bg-white/25 focus-visible:ring-2 focus-visible:ring-white focus-visible:outline-none"
                        >
                            <PiggyBank
                                className="size-5 shrink-0"
                                aria-hidden="true"
                            />
                            <span className="flex-1 text-sm">
                                {overview.has_savings_account ? (
                                    <>
                                        Ahorrado aparte:{' '}
                                        <span className="font-semibold tabular-nums">
                                            {format.money(overview.saved)}
                                        </span>
                                    </>
                                ) : (
                                    '¿Guardas dinero aparte? Crea tu hucha'
                                )}
                            </span>
                            <ArrowRight className="size-4" aria-hidden="true" />
                        </button>
                    </div>
                </section>
                <QuickButtons />

                {notices.length > 0 && (
                    <ul className="grid gap-2" aria-label="Avisos">
                        {notices.map((notice) => (
                            <li
                                key={notice.text}
                                className={cn(
                                    'flex items-start gap-3 rounded-2xl p-3.5 text-sm font-medium',
                                    notice.tone === 'warning'
                                        ? 'bg-warning-soft text-warning'
                                        : 'bg-info-soft text-info',
                                )}
                            >
                                {notice.tone === 'warning' ? (
                                    <AlertCircle
                                        className="mt-0.5 size-4 shrink-0"
                                        aria-hidden="true"
                                    />
                                ) : (
                                    <Info
                                        className="mt-0.5 size-4 shrink-0"
                                        aria-hidden="true"
                                    />
                                )}
                                {notice.text}
                            </li>
                        ))}
                    </ul>
                )}

                {/* 2. ¿Me alcanza este mes? Lo que tengo, lo que me falta por
                    cobrar y lo que me queda por pagar (lo atrasado aparte),
                    con sus botones para marcarlo. */}
                <MonthBalanceCard
                    balance={overview.month_balance}
                    locale={locale}
                    onPay={setPaying}
                    onCollect={setCollecting}
                    onInstallment={setInstallment}
                />

                {/* 3. Lo que llevo este mes: lo que ha entrado y salido de
                    verdad (día a día, en «Mis meses»). */}
                <Card>
                    <div className="flex items-baseline justify-between gap-2">
                        <h2 className="font-semibold first-letter:uppercase">
                            {monthLabel}, hasta hoy
                        </h2>
                        <Link
                            href={monthsIndex()}
                            className="text-sm text-primary underline-offset-4 hover:underline"
                        >
                            Ver mi mes
                        </Link>
                    </div>
                    <dl className="mt-3 grid grid-cols-2 gap-3">
                        <div className="rounded-2xl bg-income-soft p-3">
                            <dt className="text-sm text-muted-foreground">
                                Te ha entrado
                            </dt>
                            <dd className="text-xl font-semibold text-income tabular-nums">
                                {format.money(month.received)}
                            </dd>
                        </div>
                        <div className="rounded-2xl bg-expense-soft p-3">
                            <dt className="text-sm text-muted-foreground">
                                Has gastado
                            </dt>
                            <dd className="text-xl font-semibold text-expense tabular-nums">
                                {format.money(month.spent)}
                            </dd>
                        </div>
                    </dl>
                    {Number(month.debt_paid) > 0 && (
                        <p className="mt-2 text-sm text-muted-foreground">
                            Además, has pagado {format.money(month.debt_paid)}{' '}
                            en cuotas de deudas.
                        </p>
                    )}
                </Card>

                {/* Si el cobro llega a mitad de mes: lo que hay que cubrir
                    hasta entonces con el dinero de hoy. */}
                {overview.until_payday &&
                    overview.until_payday.until <
                        overview.month_balance.until && (
                        <UntilPaydayCard
                            until={overview.until_payday}
                            income={overview.next_cycle.income}
                            payday={overview.next_cycle.payday}
                            locale={locale}
                        />
                    )}

                {/* 4. Lo que tendrá que cubrir tu próxima nómina. Mientras su
                    periodo está en curso, ya lo cuenta «¿Te alcanza?». */}
                {!overview.next_cycle.in_progress && (
                    <NextMonthCard
                        next={overview.next_cycle}
                        locale={locale}
                        carryOver={overview.until_payday?.left ?? null}
                    />
                )}

                {/* 5. ¿Cuánto debo todavía? */}
                {debts.count > 0 && (
                    <Card>
                        <Link
                            href={paymentsIndex({ query: { ver: 'deudas' } })}
                            className="flex items-center gap-3"
                        >
                            <div className="flex-1">
                                <h2 className="text-sm font-medium text-muted-foreground">
                                    Te falta por pagar de tus deudas
                                </h2>
                                <p className="text-2xl font-semibold tabular-nums">
                                    {format.money(debts.owed)}
                                </p>
                            </div>
                            <ArrowRight
                                className="size-5 text-muted-foreground"
                                aria-hidden="true"
                            />
                        </Link>
                    </Card>
                )}
            </div>

            <ConfirmPendingSheet
                item={paying}
                kind="expense"
                accounts={overview.accounts}
                today={today}
                onClose={() => setPaying(null)}
            />
            <ConfirmPendingSheet
                item={collecting}
                kind="income"
                accounts={overview.accounts}
                today={today}
                onClose={() => setCollecting(null)}
            />
            <DebtPaymentSheet
                item={installment}
                accounts={overview.accounts}
                today={today}
                interestCategoryId={interestCategoryId}
                onClose={() => setInstallment(null)}
            />
        </>
    );
}

Dashboard.layout = {
    breadcrumbs: [{ title: 'Inicio', href: dashboard() }],
};
