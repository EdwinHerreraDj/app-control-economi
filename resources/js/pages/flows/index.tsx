import { Head, Link, setLayoutProps } from '@inertiajs/react';
import {
    CalendarClock,
    Check,
    ChevronLeft,
    ChevronRight,
    Pencil,
    Plus,
    Repeat,
    RotateCcw,
    Trash2,
} from 'lucide-react';
import { useEffect, useState } from 'react';
import TransactionController from '@/actions/App/Http/Controllers/Finance/TransactionController';
import { CategoryIcon } from '@/components/finance/category-badge';
import { TransactionForm } from '@/components/finance/movement-forms';
import { ConfirmPendingSheet } from '@/components/payments/pay-sheets';
import type { PendingItem } from '@/components/payments/pay-sheets';
import { openQuick } from '@/components/quick/quick-store';
import { Badge } from '@/components/ui/badge';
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
import { index as categoriesIndex } from '@/routes/categories';
import { index as expensesIndex } from '@/routes/expenses';
import { index as incomesIndex } from '@/routes/incomes';
import type { AccountOption, CategoryOption, Movement } from '@/types/finance';

type FlowMovement = Movement & {
    recurring: boolean;
    spending_type: string | null;
    /** Fecha prevista: la del mes al que pertenece, si la tenía. */
    planned_on: string | null;
    /** Se puede deshacer el «Ya lo pagué» / «Ya lo cobré». */
    can_unconfirm: boolean;
    /** Adelanto o parte de un cobro o pago previsto (la nómina). */
    part_of: { concept: string; date: string } | null;
    /** En lo pendiente: lo que ya se ha cobrado o pagado de ello. */
    parts_paid: string | null;
    /** Cada adelanto o parte ya cobrada o pagada, con su fecha. */
    parts: { amount: string; date: string }[];
    /** Quitado de este mes: se puede volver a poner. */
    omitted: boolean;
};

type Group = {
    id: number;
    name: string;
    icon: string;
    color: string;
    archived: boolean;
    total: string;
    pending: string;
    count: number;
    movements: FlowMovement[];
};

/** Un mes anterior con algo pendiente o pagado en el mes en curso. */
type Earlier = {
    month: string;
    pending_total: string;
    paid_total: string;
    pending: FlowMovement[];
    paid: FlowMovement[];
};

/** Ingresos: lo que cobrarás el mes que viene (la próxima nómina). */
type Upcoming = {
    month: string;
    pending_total: string;
    /** Lo ya cobrado de ese mes: adelantos y cobros enteros antes de tiempo. */
    collected_total: string;
    pending: FlowMovement[];
    collected: FlowMovement[];
    omitted: FlowMovement[];
};

type Props = {
    kind: 'expense' | 'income';
    month: string;
    previous: string;
    next: string | null;
    isCurrent: boolean;
    total: string;
    pending: string;
    groups: Group[];
    /** Pagos o cobros habituales quitados de este mes. */
    omitted: FlowMovement[];
    earlier: Earlier[];
    upcoming: Upcoming | null;
    /** Lo pagado (o cobrado) este mes de meses anteriores. */
    paidFromEarlier: string;
    accounts: (AccountOption & { savings?: boolean })[];
    categories: CategoryOption[];
    today: string;
};

type Sheet =
    | { type: 'edit'; movement: FlowMovement }
    | { type: 'delete'; movement: FlowMovement }
    | { type: 'unconfirm'; movement: FlowMovement }
    | null;

function monthName(month: string, locale: string, withYear = true): string {
    const [year, number] = month.split('-').map(Number);

    return new Intl.DateTimeFormat(locale, {
        month: 'long',
        ...(withYear ? { year: 'numeric' } : {}),
        timeZone: 'UTC',
    }).format(new Date(Date.UTC(year, number - 1, 1)));
}

function shortDay(date: string, locale: string): string {
    const [y, m, d] = date.split('-').map(Number);

    return new Intl.DateTimeFormat(locale, {
        day: 'numeric',
        month: 'short',
        timeZone: 'UTC',
    }).format(new Date(Date.UTC(y, m - 1, d)));
}

/** «607,43 € el 20 nov» (y los demás adelantos, si hay varios). */
function partsText(
    parts: { amount: string; date: string }[],
    money: (amount: string) => string,
    locale: string,
): string {
    return parts
        .map(
            (part) => `${money(part.amount)} el ${shortDay(part.date, locale)}`,
        )
        .join(' y ');
}

/** Textos que cambian entre gastos e ingresos. */
function wordsFor(isExpense: boolean) {
    return isExpense
        ? {
              toDo: 'Te queda por pagar',
              doneOn: 'Pagado el',
              confirm: 'Ya lo pagué',
              undo: 'No lo he pagado',
              doneNow: 'Pagado este mes',
              already: 'Ya has pagado',
              left: 'faltan',
              partOf: 'Parte de tu',
              before: 'Además, pagaste antes',
          }
        : {
              toDo: 'Te queda por cobrar',
              doneOn: 'Cobrado el',
              confirm: 'Ya lo cobré',
              undo: 'No lo he cobrado',
              doneNow: 'Cobrado este mes',
              already: 'Ya has cobrado',
              left: 'faltan',
              partOf: 'Adelanto de tu',
              before: 'Además, cobraste por adelantado',
          };
}

export default function Flows(props: Props) {
    const { kind, month, previous, next, isCurrent, groups, earlier, today } =
        props;
    const format = useFormat();
    const locale = format.preferences.number_locale;
    const [sheet, setSheet] = useState<Sheet>(null);
    const [paying, setPaying] = useState<PendingItem | null>(null);
    const isExpense = kind === 'expense';
    const words = wordsFor(isExpense);
    const route = isExpense ? expensesIndex : incomesIndex;
    const sign = isExpense ? '−' : '+';
    const tone = isExpense ? 'text-expense' : 'text-income';

    // Lo pendiente del mes, por fecha; lo ya hecho, agrupado por categoría.
    const pendingThisMonth = groups
        .flatMap((group) =>
            group.movements.filter((m) => m.status === 'planned'),
        )
        .sort((a, b) => a.occurred_on.localeCompare(b.occurred_on));
    const paidGroups = groups
        .map((group) => ({
            ...group,
            done: group.movements.filter((m) => m.status === 'confirmed'),
        }))
        .filter((group) => group.done.length > 0);

    // Lo ya ocurrido en su color; si solo hay pendientes, se ve en ámbar.
    const groupAmount = (group: Group) =>
        Number(group.total) > 0
            ? { text: format.money(group.total), className: tone }
            : {
                  text: `Pendiente ${format.money(group.pending)}`,
                  className: 'text-warning',
              };

    const toPendingItem = (movement: FlowMovement): PendingItem => ({
        id: movement.id,
        concept: movement.concept,
        amount: movement.amount,
        date: movement.occurred_on,
        overdue: movement.occurred_on < today,
        account: movement.account,
        variable: movement.nature === 'variable',
    });

    // Qué pasa al borrar: lo previsto (la nómina, el alquiler) nunca se
    // pierde sin querer.
    const deleteTexts = (movement: FlowMovement) => {
        const day = shortDay(
            movement.planned_on ?? movement.occurred_on,
            locale,
        );
        const what = isExpense ? 'pago' : 'cobro';

        if (movement.part_of) {
            return {
                title: isExpense
                    ? `¿Quitar este pago de tu ${movement.part_of.concept}?`
                    : `¿Quitar este adelanto de tu ${movement.part_of.concept}?`,
                description: `Sus ${format.money(movement.amount)} dejan de contar y vuelven a lo que te falta por ${isExpense ? 'pagar' : 'cobrar'} de tu ${movement.part_of.concept} del ${shortDay(movement.part_of.date, locale)}.`,
                button: 'Quitar',
            };
        }

        if (movement.recurring && movement.status === 'confirmed') {
            return {
                title: `¿Quitar «${movement.concept}» del ${day}?`,
                description: `Es un ${what} habitual: volverá a «${words.toDo}» y dejará de ${isExpense ? 'descontarse de' : 'sumarse a'} tu dinero. Si este mes no lo vas a ${isExpense ? 'pagar' : 'cobrar'}, después puedes quitarlo también.`,
                button: 'Quitar',
            };
        }

        if (movement.recurring) {
            return {
                title: `¿Quitar «${movement.concept}» de este mes?`,
                description: `No contará este mes; los próximos meses seguirá apareciendo. Si te equivocas, puedes volver a ponerlo desde «Quitados de este mes».`,
                button: 'Quitar de este mes',
            };
        }

        return {
            title: `¿Borrar «${movement.concept}»?`,
            description: `Desaparecerá de tus ${isExpense ? 'gastos' : 'ingresos'} y tus cuentas se recalcularán al momento.`,
            button: 'Borrar',
        };
    };

    const rowActions = {
        onEdit: (movement: FlowMovement) =>
            setSheet({ type: 'edit', movement }),
        onDelete: (movement: FlowMovement) =>
            setSheet({ type: 'delete', movement }),
        onUndo: (movement: FlowMovement) =>
            setSheet({ type: 'unconfirm', movement }),
        onConfirm: (movement: FlowMovement) =>
            setPaying(toPendingItem(movement)),
    };

    // La misma página sirve para gastos e ingresos: la miga de pan se ajusta.
    useEffect(() => {
        setLayoutProps({
            breadcrumbs: [
                {
                    title: isExpense ? 'Gastos' : 'Ingresos',
                    href: isExpense ? expensesIndex() : incomesIndex(),
                },
            ],
        });
    }, [isExpense]);

    return (
        <>
            <Head title={isExpense ? 'Gastos' : 'Ingresos'} />

            <div className="mx-auto flex w-full max-w-3xl flex-col gap-6 p-4 md:p-6">
                <header className="flex items-center justify-between gap-2">
                    <Button variant="ghost" size="icon" asChild>
                        <Link
                            href={route({ query: { month: previous } })}
                            aria-label="Mes anterior"
                            preserveScroll
                        >
                            <ChevronLeft aria-hidden="true" />
                        </Link>
                    </Button>
                    <div className="text-center">
                        <h1 className="text-2xl font-semibold">
                            {isExpense ? 'Gastos' : 'Ingresos'}
                        </h1>
                        <p className="text-sm text-muted-foreground first-letter:uppercase">
                            {monthName(month, locale)}
                        </p>
                    </div>
                    {next ? (
                        <Button variant="ghost" size="icon" asChild>
                            <Link
                                href={route({ query: { month: next } })}
                                aria-label="Mes siguiente"
                                preserveScroll
                            >
                                <ChevronRight aria-hidden="true" />
                            </Link>
                        </Button>
                    ) : (
                        <span className="size-9" aria-hidden="true" />
                    )}
                </header>

                <section
                    className={cn(
                        'rounded-3xl p-5',
                        isExpense ? 'bg-expense-soft' : 'bg-income-soft',
                    )}
                >
                    <p className="text-sm font-medium text-muted-foreground">
                        {/* Los gastos cuentan en el mes al que pertenecen
                            (aunque se paguen después); los ingresos, el día
                            en que llega el dinero. */}
                        {isExpense
                            ? `Gastos de ${monthName(month, locale, false)}`
                            : isCurrent
                              ? 'Este mes te ha entrado'
                              : 'Ese mes te entró'}
                    </p>
                    <p
                        className={cn(
                            'text-4xl font-semibold tracking-tight tabular-nums',
                            tone,
                        )}
                    >
                        {format.money(props.total)}
                    </p>
                    {Number(props.pending) > 0 && (
                        <p className="mt-1 flex items-center gap-1.5 text-sm text-warning">
                            <CalendarClock
                                className="size-4"
                                aria-hidden="true"
                            />
                            {isExpense
                                ? `Y ${format.money(props.pending)} pendientes de pagar`
                                : `Y ${format.money(props.pending)} pendientes de cobrar`}
                        </p>
                    )}
                    {Number(props.paidFromEarlier) > 0 && (
                        <p className="mt-1 text-sm text-muted-foreground">
                            {isExpense
                                ? `Además, este mes has pagado ${format.money(props.paidFromEarlier)} de meses anteriores.`
                                : `Además, este mes has cobrado ${format.money(props.paidFromEarlier)} de meses anteriores.`}
                        </p>
                    )}
                </section>

                <section className="space-y-3" aria-labelledby="tiles-title">
                    <h2 id="tiles-title" className="font-semibold">
                        {isExpense
                            ? 'Toca en qué gastaste para apuntarlo'
                            : 'Toca de dónde te entró para apuntarlo'}
                    </h2>
                    <ul className="grid grid-cols-3 gap-2 sm:grid-cols-4 lg:grid-cols-5">
                        {groups
                            .filter((group) => !group.archived)
                            .map((group) => (
                                <li key={group.id}>
                                    <button
                                        type="button"
                                        onClick={() =>
                                            openQuick(kind, group.id)
                                        }
                                        className="flex h-full min-h-24 w-full flex-col items-center justify-center gap-1.5 rounded-2xl border bg-card p-2 text-center shadow-xs transition-colors hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none active:scale-[0.98]"
                                    >
                                        <CategoryIcon
                                            icon={group.icon}
                                            color={group.color}
                                        />
                                        <span className="line-clamp-2 text-xs leading-tight font-medium">
                                            {group.name}
                                        </span>
                                        <span
                                            className={cn(
                                                'text-xs tabular-nums',
                                                group.count > 0
                                                    ? cn(
                                                          'font-semibold',
                                                          groupAmount(group)
                                                              .className,
                                                      )
                                                    : 'text-muted-foreground',
                                            )}
                                        >
                                            {group.count > 0
                                                ? groupAmount(group).text
                                                : 'Apuntar'}
                                        </span>
                                    </button>
                                </li>
                            ))}
                        <li>
                            <Link
                                href={categoriesIndex()}
                                className="flex h-full min-h-24 w-full flex-col items-center justify-center gap-1.5 rounded-2xl border border-dashed p-2 text-center text-xs font-medium text-muted-foreground hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
                            >
                                <Plus className="size-5" aria-hidden="true" />
                                Nueva categoría
                            </Link>
                        </li>
                    </ul>
                </section>

                {/* El mes que se está viendo. */}
                <section
                    className="space-y-3"
                    aria-labelledby={`month-${month}`}
                >
                    <MonthHeading
                        id={`month-${month}`}
                        title={monthName(month, locale, false)}
                        amount={
                            Number(props.total) > 0
                                ? `${sign} ${format.money(props.total)}`
                                : null
                        }
                        className={tone}
                    />

                    {pendingThisMonth.length === 0 &&
                    paidGroups.length === 0 ? (
                        <p className="rounded-2xl border border-dashed p-6 text-center text-sm text-muted-foreground">
                            {isExpense
                                ? isCurrent
                                    ? 'Aún no has apuntado gastos este mes.'
                                    : 'No apuntaste gastos ese mes.'
                                : isCurrent
                                  ? 'Aún no has apuntado ingresos este mes.'
                                  : 'No apuntaste ingresos ese mes.'}
                        </p>
                    ) : (
                        <>
                            {pendingThisMonth.length > 0 && (
                                <PendingCard
                                    title={words.toDo}
                                    total={props.pending}
                                    items={pendingThisMonth}
                                    words={words}
                                    today={today}
                                    locale={locale}
                                    actions={rowActions}
                                    showCategory
                                />
                            )}

                            {paidGroups.map((group) => (
                                <article
                                    key={group.id}
                                    className="overflow-hidden rounded-2xl border bg-card shadow-xs"
                                >
                                    <header className="flex items-center gap-3 border-b bg-muted/40 p-4">
                                        <CategoryIcon
                                            icon={group.icon}
                                            color={group.color}
                                        />
                                        <div className="min-w-0 flex-1">
                                            <h3 className="truncate font-semibold">
                                                {group.name}
                                            </h3>
                                            <p className="text-xs text-muted-foreground">
                                                {group.done.length === 1
                                                    ? '1 movimiento'
                                                    : `${group.done.length} movimientos`}
                                            </p>
                                        </div>
                                        <p
                                            className={cn(
                                                'text-right text-lg font-semibold tabular-nums',
                                                tone,
                                            )}
                                        >
                                            {format.money(group.total)}
                                        </p>
                                    </header>
                                    <ul className="divide-y">
                                        {group.done.map((movement) => (
                                            <DoneRow
                                                key={movement.id}
                                                movement={movement}
                                                words={words}
                                                sign={sign}
                                                tone={tone}
                                                locale={locale}
                                                actions={rowActions}
                                            />
                                        ))}
                                    </ul>
                                </article>
                            ))}
                        </>
                    )}

                    {props.omitted.length > 0 && (
                        <OmittedCard
                            title="Quitados de este mes"
                            text={
                                isExpense
                                    ? 'No cuentan como pagos de este mes. Si fue un error, vuelve a ponerlos.'
                                    : 'No cuentan como cobros de este mes. Si fue un error, vuelve a ponerlos.'
                            }
                            items={props.omitted}
                            locale={locale}
                        />
                    )}
                </section>

                {/* Ingresos: lo que cobrarás el mes que viene, con lo que ya
                    te adelantaron de ello. */}
                {props.upcoming && (
                    <UpcomingSection
                        upcoming={props.upcoming}
                        words={words}
                        today={today}
                        locale={locale}
                        actions={rowActions}
                    />
                )}

                {/* Meses anteriores: lo que quedó pendiente y lo que de ellos
                    se ha pagado este mes (con la nómina de principios de mes). */}
                {earlier.map((item) => (
                    <section
                        key={item.month}
                        className="space-y-3"
                        aria-labelledby={`month-${item.month}`}
                    >
                        <MonthHeading
                            id={`month-${item.month}`}
                            title={monthName(
                                item.month,
                                locale,
                                item.month.slice(0, 4) !== month.slice(0, 4),
                            )}
                            amount={null}
                            className={tone}
                        />

                        {item.pending.length > 0 && (
                            <PendingCard
                                title={words.toDo}
                                total={item.pending_total}
                                items={item.pending}
                                words={words}
                                today={today}
                                locale={locale}
                                actions={rowActions}
                                showCategory
                            />
                        )}

                        {item.paid.length > 0 && (
                            <article className="overflow-hidden rounded-2xl border bg-card shadow-xs">
                                <header className="flex items-center gap-3 border-b bg-muted/40 p-4">
                                    <span className="flex size-9 shrink-0 items-center justify-center rounded-xl bg-primary/10 text-primary">
                                        <Check
                                            className="size-5"
                                            aria-hidden="true"
                                        />
                                    </span>
                                    <h3 className="min-w-0 flex-1 truncate font-semibold">
                                        {words.doneNow}
                                    </h3>
                                    <p
                                        className={cn(
                                            'text-right text-lg font-semibold tabular-nums',
                                            tone,
                                        )}
                                    >
                                        {format.money(item.paid_total)}
                                    </p>
                                </header>
                                <ul className="divide-y">
                                    {item.paid.map((movement) => (
                                        <DoneRow
                                            key={movement.id}
                                            movement={movement}
                                            words={words}
                                            sign={sign}
                                            tone={tone}
                                            locale={locale}
                                            actions={rowActions}
                                            showCategory
                                        />
                                    ))}
                                </ul>
                            </article>
                        )}
                    </section>
                ))}
            </div>

            <ConfirmPendingSheet
                item={paying}
                kind={kind}
                accounts={props.accounts.filter((a) => !a.archived)}
                today={today}
                onClose={() => setPaying(null)}
            />

            <Dialog
                open={sheet !== null}
                onOpenChange={(open) => !open && setSheet(null)}
            >
                <DialogContent>
                    {sheet?.type === 'edit' && (
                        <TransactionForm
                            kind={kind}
                            movement={sheet.movement}
                            accounts={props.accounts}
                            categories={props.categories}
                            today={today}
                            onDone={() => setSheet(null)}
                        />
                    )}
                    {sheet?.type === 'delete' && (
                        <>
                            <DialogTitle>
                                {deleteTexts(sheet.movement).title}
                            </DialogTitle>
                            <DialogDescription>
                                {deleteTexts(sheet.movement).description}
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
                                                sheet.movement.id,
                                            ),
                                            'delete',
                                        );
                                        setSheet(null);
                                    }}
                                >
                                    {deleteTexts(sheet.movement).button}
                                </Button>
                            </DialogFooter>
                        </>
                    )}
                    {sheet?.type === 'unconfirm' && (
                        <>
                            <DialogTitle>
                                {isExpense
                                    ? `¿Aún no has pagado «${sheet.movement.concept}»?`
                                    : `¿Aún no has cobrado «${sheet.movement.concept}»?`}
                            </DialogTitle>
                            <DialogDescription>
                                Volverá a «{words.toDo}» con su fecha prevista (
                                {shortDay(
                                    sheet.movement.planned_on ??
                                        sheet.movement.occurred_on,
                                    locale,
                                )}
                                ) y{' '}
                                {isExpense
                                    ? 'dejará de descontarse de tu dinero.'
                                    : 'dejará de sumarse a tu dinero.'}
                            </DialogDescription>
                            <DialogFooter className="gap-2">
                                <DialogClose asChild>
                                    <Button variant="secondary">
                                        Cancelar
                                    </Button>
                                </DialogClose>
                                <Button
                                    onClick={() => {
                                        quickAction(
                                            TransactionController.unconfirm.url(
                                                sheet.movement.id,
                                            ),
                                        );
                                        setSheet(null);
                                    }}
                                >
                                    {isExpense
                                        ? 'Sí, aún no lo he pagado'
                                        : 'Sí, aún no lo he cobrado'}
                                </Button>
                            </DialogFooter>
                        </>
                    )}
                </DialogContent>
            </Dialog>
        </>
    );
}

type Words = ReturnType<typeof wordsFor>;

type RowActions = {
    onEdit: (movement: FlowMovement) => void;
    onDelete: (movement: FlowMovement) => void;
    onUndo: (movement: FlowMovement) => void;
    onConfirm: (movement: FlowMovement) => void;
};

function MonthHeading({
    id,
    title,
    amount,
    className,
}: {
    id: string;
    title: string;
    amount: string | null;
    className: string;
}) {
    return (
        <div className="flex items-baseline justify-between gap-3 border-b pb-2">
            <h2
                id={id}
                className="text-xl font-semibold first-letter:uppercase"
            >
                {title}
            </h2>
            {amount && (
                <p
                    className={cn(
                        'text-lg font-semibold tabular-nums',
                        className,
                    )}
                >
                    {amount}
                </p>
            )}
        </div>
    );
}

/** Lista en ámbar de lo que aún queda por pagar o cobrar. */
function PendingCard({
    title,
    total,
    items,
    words,
    today,
    locale,
    actions,
    showCategory = false,
}: {
    title: string;
    total: string;
    items: FlowMovement[];
    words: Words;
    today: string;
    locale: string;
    actions: RowActions;
    showCategory?: boolean;
}) {
    const format = useFormat();

    return (
        <article className="overflow-hidden rounded-2xl border border-warning/40 bg-card shadow-xs">
            <header className="flex items-center gap-3 border-b border-warning/30 bg-warning-soft p-4">
                <span className="flex size-9 shrink-0 items-center justify-center rounded-xl bg-background/60 text-warning">
                    <CalendarClock className="size-5" aria-hidden="true" />
                </span>
                <h3 className="min-w-0 flex-1 truncate font-semibold">
                    {title}
                </h3>
                <p className="text-right text-lg font-semibold text-warning tabular-nums">
                    {format.money(total)}
                </p>
            </header>
            <ul className="divide-y">
                {items.map((movement) => {
                    const overdue = movement.occurred_on < today;

                    return (
                        <li key={movement.id} className="py-1 pr-2 pl-4">
                            <div className="flex items-center gap-2">
                                <button
                                    type="button"
                                    disabled={movement.debt_managed}
                                    onClick={() => actions.onEdit(movement)}
                                    className="flex min-w-0 flex-1 items-center gap-3 rounded-lg py-2 text-left disabled:cursor-default"
                                >
                                    {showCategory && movement.category && (
                                        <CategoryIcon
                                            icon={movement.category.icon}
                                            color={movement.category.color}
                                        />
                                    )}
                                    <span className="min-w-0 flex-1">
                                        <span className="block truncate text-sm font-medium">
                                            {movement.concept}
                                        </span>
                                        <span
                                            className={cn(
                                                'block text-xs',
                                                overdue
                                                    ? 'text-warning'
                                                    : 'text-muted-foreground',
                                            )}
                                        >
                                            {overdue
                                                ? `Pendiente desde el ${shortDay(movement.occurred_on, locale)}`
                                                : `Para el ${shortDay(movement.occurred_on, locale)}`}
                                        </span>
                                        {movement.parts.length > 0 && (
                                            <span className="block text-xs text-muted-foreground">
                                                {`${words.already} ${partsText(movement.parts, format.money, locale)} · ${words.left} ${format.money(movement.amount)}`}
                                            </span>
                                        )}
                                    </span>
                                    <span className="shrink-0 text-sm font-semibold text-muted-foreground tabular-nums">
                                        {format.money(movement.amount)}
                                    </span>
                                </button>
                                <RowButtons
                                    movement={movement}
                                    actions={actions}
                                />
                            </div>
                            {!movement.debt_managed && (
                                <div className="pb-2">
                                    <Button
                                        size="sm"
                                        variant="outline"
                                        onClick={() =>
                                            actions.onConfirm(movement)
                                        }
                                    >
                                        <Check aria-hidden="true" />
                                        {words.confirm}
                                    </Button>
                                </div>
                            )}
                        </li>
                    );
                })}
            </ul>
        </article>
    );
}

/** Algo ya pagado o cobrado, con la opción de deshacerlo. */
function DoneRow({
    movement,
    words,
    sign,
    tone,
    locale,
    actions,
    showCategory = false,
}: {
    movement: FlowMovement;
    words: Words;
    sign: string;
    tone: string;
    locale: string;
    actions: RowActions;
    showCategory?: boolean;
}) {
    const format = useFormat();
    const planned = movement.planned_on;
    // Pertenece a un mes, pero se pagó en otro: se dicen las dos fechas.
    const otherMonth =
        planned !== null &&
        planned.slice(0, 7) !== movement.occurred_on.slice(0, 7);

    return (
        <li className="py-1 pr-2 pl-4">
            <div className="flex items-center gap-2">
                <button
                    type="button"
                    disabled={movement.debt_managed}
                    onClick={() => actions.onEdit(movement)}
                    className="flex min-w-0 flex-1 items-center gap-3 rounded-lg py-2 text-left disabled:cursor-default"
                >
                    {showCategory && movement.category ? (
                        <CategoryIcon
                            icon={movement.category.icon}
                            color={movement.category.color}
                        />
                    ) : (
                        <span className="w-12 shrink-0 text-xs text-muted-foreground">
                            {shortDay(planned ?? movement.occurred_on, locale)}
                        </span>
                    )}
                    <span className="min-w-0 flex-1">
                        <span className="block truncate text-sm font-medium">
                            {movement.concept}
                        </span>
                        {movement.part_of && (
                            <span className="block text-xs text-muted-foreground">
                                {`${words.partOf} ${movement.part_of.concept} del ${shortDay(movement.part_of.date, locale)}`}
                            </span>
                        )}
                        {movement.parts.length > 0 && (
                            <span className="block text-xs text-muted-foreground">
                                {`${words.before} ${partsText(movement.parts, format.money, locale)}`}
                            </span>
                        )}
                        {(otherMonth || showCategory) && (
                            <span className="block text-xs text-muted-foreground">
                                {[
                                    showCategory && planned
                                        ? `Del ${shortDay(planned, locale)}`
                                        : null,
                                    `${words.doneOn} ${shortDay(movement.occurred_on, locale)}`,
                                ]
                                    .filter(Boolean)
                                    .join(' · ')}
                            </span>
                        )}
                        <span className="flex flex-wrap gap-1">
                            {movement.recurring && (
                                <Badge variant="outline">
                                    <Repeat aria-hidden="true" />
                                    Habitual
                                </Badge>
                            )}
                            {movement.spending_type === 'treat' && (
                                <Badge variant="outline">Un gusto</Badge>
                            )}
                        </span>
                    </span>
                    <span
                        className={cn(
                            'shrink-0 text-sm font-semibold tabular-nums',
                            tone,
                        )}
                    >
                        {sign} {format.money(movement.amount)}
                    </span>
                </button>
                <RowButtons movement={movement} actions={actions} />
            </div>
            {movement.can_unconfirm && (
                <div className="pb-2">
                    <Button
                        size="sm"
                        variant="ghost"
                        className="h-8 px-2 text-muted-foreground"
                        onClick={() => actions.onUndo(movement)}
                    >
                        <RotateCcw aria-hidden="true" />
                        {words.undo}
                    </Button>
                </div>
            )}
        </li>
    );
}

/** Editar y borrar, siempre a la vista. */
function RowButtons({
    movement,
    actions,
}: {
    movement: FlowMovement;
    actions: RowActions;
}) {
    // Las cuotas de deudas se cambian desde la deuda.
    if (movement.debt_managed) {
        return null;
    }

    return (
        <>
            <Button
                variant="ghost"
                size="icon"
                className="size-9 shrink-0 text-muted-foreground"
                aria-label={`Editar ${movement.concept}`}
                onClick={() => actions.onEdit(movement)}
            >
                <Pencil aria-hidden="true" />
            </Button>
            <Button
                variant="ghost"
                size="icon"
                className="size-9 shrink-0 text-muted-foreground"
                aria-label={`Borrar ${movement.concept}`}
                onClick={() => actions.onDelete(movement)}
            >
                <Trash2 aria-hidden="true" />
            </Button>
        </>
    );
}

/** Pagos o cobros habituales quitados: se pueden volver a poner. */
function OmittedCard({
    title,
    text,
    items,
    locale,
}: {
    title: string;
    text: string;
    items: FlowMovement[];
    locale: string;
}) {
    const format = useFormat();

    return (
        <article className="overflow-hidden rounded-2xl border border-dashed bg-card">
            <header className="border-b p-4">
                <h3 className="font-semibold">{title}</h3>
                <p className="text-xs text-muted-foreground">{text}</p>
            </header>
            <ul className="divide-y">
                {items.map((movement) => (
                    <li
                        key={movement.id}
                        className="flex flex-wrap items-center gap-x-3 gap-y-2 p-3 pl-4"
                    >
                        <span className="min-w-0 flex-1">
                            <span className="block truncate text-sm font-medium">
                                {movement.concept}
                            </span>
                            <span className="block text-xs text-muted-foreground">
                                {`Del ${shortDay(movement.planned_on ?? movement.occurred_on, locale)} · ${format.money(movement.amount)}`}
                            </span>
                        </span>
                        <Button
                            size="sm"
                            variant="outline"
                            onClick={() =>
                                quickAction(
                                    TransactionController.restore.url(
                                        movement.id,
                                    ),
                                )
                            }
                        >
                            <RotateCcw aria-hidden="true" />
                            Volver a ponerlo
                        </Button>
                    </li>
                ))}
            </ul>
        </article>
    );
}

/**
 * «Tu próxima nómina»: lo que cobrarás el mes que viene. Lo adelantado ya
 * está en tu dinero (y en los ingresos del mes en que llegó); aquí se ve lo
 * que falta y se puede apuntar un adelanto más.
 */
function UpcomingSection({
    upcoming,
    words,
    today,
    locale,
    actions,
}: {
    upcoming: Upcoming;
    words: Words;
    today: string;
    locale: string;
    actions: RowActions;
}) {
    const format = useFormat();
    const month = monthName(upcoming.month, locale, false);
    const hasPending = upcoming.pending.length > 0;
    const hasCollected = Number(upcoming.collected_total) > 0;

    if (
        !hasPending &&
        upcoming.collected.length === 0 &&
        upcoming.omitted.length === 0
    ) {
        return null;
    }

    const summary = hasCollected
        ? hasPending
            ? `Ya te han adelantado ${format.money(upcoming.collected_total)}: está en lo que tienes ahora. Te falta por cobrar ${format.money(upcoming.pending_total)}.`
            : `Ya has cobrado ${format.money(upcoming.collected_total)} de ${month}: está en lo que tienes ahora. No te queda nada por cobrar de ese mes.`
        : hasPending
          ? `Esperas cobrar ${format.money(upcoming.pending_total)}. Si te adelantan algo, pulsa «${words.confirm}» y elige «Es un adelanto o una parte».`
          : `Tus cobros de ${month} están quitados y no cuentan. Si fue un error, vuelve a ponerlos.`;

    return (
        <section className="space-y-3" aria-labelledby="upcoming-title">
            <MonthHeading
                id="upcoming-title"
                title={`Lo que cobrarás en ${month}`}
                amount={null}
                className="text-income"
            />
            <p className="text-sm text-muted-foreground">{summary}</p>

            {hasPending && (
                <PendingCard
                    title={words.toDo}
                    total={upcoming.pending_total}
                    items={upcoming.pending}
                    words={words}
                    today={today}
                    locale={locale}
                    actions={actions}
                    showCategory
                />
            )}

            {upcoming.collected.length > 0 && (
                <article className="overflow-hidden rounded-2xl border bg-card shadow-xs">
                    <header className="flex items-center gap-3 border-b bg-muted/40 p-4">
                        <span className="flex size-9 shrink-0 items-center justify-center rounded-xl bg-primary/10 text-primary">
                            <Check className="size-5" aria-hidden="true" />
                        </span>
                        <h3 className="min-w-0 flex-1 truncate font-semibold">
                            Cobrado antes de tiempo
                        </h3>
                    </header>
                    <ul className="divide-y">
                        {upcoming.collected.map((movement) => (
                            <DoneRow
                                key={movement.id}
                                movement={movement}
                                words={words}
                                sign="+"
                                tone="text-income"
                                locale={locale}
                                actions={actions}
                                showCategory
                            />
                        ))}
                    </ul>
                </article>
            )}

            {upcoming.omitted.length > 0 && (
                <OmittedCard
                    title={`Quitados de ${month}`}
                    text="No cuentan como cobros de ese mes. Si fue un error, vuelve a ponerlos."
                    items={upcoming.omitted}
                    locale={locale}
                />
            )}
        </section>
    );
}
