<?php

namespace App\Http\Controllers;

use App\Enums\AccountType;
use App\Enums\CategoryKind;
use App\Enums\TransactionKind;
use App\Enums\TransactionStatus;
use App\Finance\RecurringGenerator;
use App\Models\Account;
use App\Models\Category;
use App\Models\Transaction;
use App\Models\User;
use App\Support\Money;
use Carbon\CarbonImmutable;
use Illuminate\Database\Eloquent\Builder;
use Illuminate\Database\Eloquent\Collection as EloquentCollection;
use Illuminate\Http\Request;
use Illuminate\Support\Collection;
use Inertia\Inertia;
use Inertia\Response;

/**
 * Apartados «Gastos» e «Ingresos»: lo de cada mes agrupado por categoría.
 *
 * Cada movimiento cuenta en el mes al que pertenece: el de su fecha prevista
 * si la tenía (el alquiler de noviembre pagado el 2 de diciembre es de
 * noviembre) o, si no, el del día en que ocurrió. El saldo y «Mis meses»
 * siguen contando el día en que el dinero entró o salió de verdad.
 *
 * Se muestran siempre las categorías de la persona (con su icono), aunque
 * todavía no tengan movimientos: desde ellas se apunta con un toque.
 */
class CategoryFlowController extends Controller
{
    /** Meses hacia atrás en los que se busca lo que quedó pendiente. */
    private const EARLIER_MONTHS = 12;

    public function expenses(Request $request): Response
    {
        return $this->render($request, TransactionKind::Expense);
    }

    public function incomes(Request $request): Response
    {
        return $this->render($request, TransactionKind::Income);
    }

    private function render(Request $request, TransactionKind $kind): Response
    {
        /** @var User $user */
        $user = $request->user();
        // Si falta algún cobro o pago habitual (la nómina de este mes), vuelve
        // a aparecer como pendiente.
        app(RecurringGenerator::class)->forUser($user);
        $current = $user->today()->startOfMonth();
        $requested = (string) $request->query('month', '');
        $month = preg_match('/^\d{4}-(0[1-9]|1[0-2])$/', $requested)
            ? CarbonImmutable::createFromFormat('!Y-m', $requested, $user->timezone)
            : $current;

        if ($month->greaterThan($current)) {
            $month = $current;
        }

        $from = $month->startOfMonth();
        // Hasta el día siguiente sin incluirlo: cuenta todo el último día.
        $until = $month->endOfMonth()->addDay();
        $currency = (string) $user->currency;
        $isCurrent = $month->equalTo($current);
        $earlier = $isCurrent ? $this->earlier($user, $kind, $from, $until) : [];

        $movements = $this->movements($user, $kind)
            ->where(fn (Builder $q) => $this->inMonth($q, $kind, $from, $until))
            ->orderByDesc('occurred_on')
            ->orderByDesc('id')
            ->get();

        // Pagos y cobros habituales quitados de este mes: se pueden volver a
        // poner si fue un error.
        $omitted = Transaction::query()->ownedBy($user)
            ->where('kind', $kind->value)
            ->where('status', TransactionStatus::Planned->value)
            ->whereNotNull('voided_at')
            ->where('void_reason', Transaction::OMITTED)
            ->where(fn (Builder $q) => $this->inMonth($q, $kind, $from, $until))
            ->with(['account:id,name', 'category:id,name,icon,color'])
            ->orderBy('occurred_on')
            ->get();

        $categoryKind = $kind === TransactionKind::Income ? CategoryKind::Income : CategoryKind::Expense;
        $usedIds = $movements->pluck('category_id')->filter()->unique();

        // Las activas y las archivadas que tengan algo este mes.
        $categories = Category::query()->ownedBy($user)
            ->where('kind', $categoryKind->value)
            ->where(fn ($query) => $query->whereNull('archived_at')->orWhereIn('id', $usedIds))
            ->orderBy('name')
            ->get();

        /** @var Collection<int, Collection<int, Transaction>> $byCategory */
        $byCategory = $movements->groupBy('category_id');

        $groups = $categories->map(function (Category $category) use ($byCategory, $currency) {
            $items = $byCategory->get($category->id, collect());

            return [
                'id' => $category->id,
                'name' => $category->name,
                'icon' => $category->icon,
                'color' => $category->color,
                'archived' => $category->isArchived(),
                'total' => Money::toDecimal($this->sum($items, TransactionStatus::Confirmed), $currency),
                'pending' => Money::toDecimal($this->sum($items, TransactionStatus::Planned), $currency),
                'count' => $items->count(),
                'movements' => $items->map(fn (Transaction $t) => $this->present($t, $category))->values(),
            ];
        })
            // Primero donde más dinero se ha movido; las vacías, al final.
            ->sortBy([
                fn (array $a, array $b) => ($b['count'] > 0) <=> ($a['count'] > 0),
                fn (array $a, array $b) => Money::toMinor($b['total'], $currency) <=> Money::toMinor($a['total'], $currency),
                fn (array $a, array $b) => strcmp($a['name'], $b['name']),
            ])
            ->values();

        return Inertia::render('flows/index', [
            'kind' => $kind->value,
            'month' => $month->format('Y-m'),
            'previous' => $month->subMonthNoOverflow()->format('Y-m'),
            'next' => $month->lessThan($current) ? $month->addMonthNoOverflow()->format('Y-m') : null,
            'isCurrent' => $isCurrent,
            'total' => Money::toDecimal($this->sum($movements, TransactionStatus::Confirmed), $currency),
            'pending' => Money::toDecimal($this->sum($movements, TransactionStatus::Planned), $currency),
            'groups' => $groups,
            'omitted' => $omitted->map(fn (Transaction $t) => $this->present($t, $t->category))->values(),
            // Solo en el mes en curso: lo de meses anteriores que aún queda
            // pendiente y lo que de ellos se ha pagado este mes.
            // Solo en Ingresos del mes en curso: lo que cobrarás el mes que
            // viene (la próxima nómina), con lo que ya te adelantaron.
            'upcoming' => $isCurrent && $kind === TransactionKind::Income
                ? $this->upcoming($user, $until, $until->addMonthNoOverflow())
                : null,
            'earlier' => array_map(fn (array $item) => array_diff_key($item, ['paid_minor' => true]), $earlier),
            'paidFromEarlier' => Money::toDecimal(
                array_sum(array_map(fn (array $item) => $item['paid_minor'], $earlier)),
                $currency,
            ),
            'accounts' => Account::query()->ownedBy($user)->orderBy('name')->get(['id', 'name', 'archived_at', 'type'])
                ->map(fn (Account $a) => [
                    'id' => $a->id,
                    'name' => $a->name,
                    'archived' => $a->isArchived(),
                    'savings' => $a->type === AccountType::Savings,
                ]),
            'categories' => Category::query()->ownedBy($user)->orderBy('name')->get(['id', 'kind', 'name', 'icon', 'color', 'archived_at'])
                ->map(fn (Category $c) => [
                    'id' => $c->id, 'kind' => $c->kind->value, 'name' => $c->name,
                    'icon' => $c->icon, 'color' => $c->color, 'archived' => $c->isArchived(),
                ]),
            'today' => $user->today()->toDateString(),
        ]);
    }

    /**
     * Meses anteriores con algo que ver ahora: lo que sigue pendiente y lo
     * que se ha pagado (o cobrado) en el mes en curso. Del más reciente al
     * más antiguo.
     *
     * @return list<array<string, mixed>>
     */
    private function earlier(User $user, TransactionKind $kind, CarbonImmutable $from, CarbonImmutable $until): array
    {
        $currency = (string) $user->currency;
        $since = $from->subMonthsNoOverflow(self::EARLIER_MONTHS);

        $pending = $this->movements($user, $kind)
            ->where('status', TransactionStatus::Planned->value)
            ->where(fn (Builder $q) => $this->belongsBetween($q, $since, $from))
            ->with('category:id,name,icon,color')
            ->get();

        // Los ingresos cuentan el día en que llegan: lo cobrado este mes ya
        // está en el mes, aunque fuera de uno anterior.
        $paidNow = $kind === TransactionKind::Income
            ? new EloquentCollection
            : $this->movements($user, $kind)
                ->where('status', TransactionStatus::Confirmed->value)
                ->where('occurred_on', '>=', $from->toDateString())
                ->where('occurred_on', '<', $until->toDateString())
                ->where(fn (Builder $q) => $this->belongsBetween($q, $since, $from))
                ->with('category:id,name,icon,color')
                ->get();

        $belongs = fn (Transaction $t) => ($t->occurrence_on ?? $t->occurred_on)->format('Y-m');
        $byDate = fn (Collection $items) => $items
            ->sortBy(fn (Transaction $t) => [($t->occurrence_on ?? $t->occurred_on)->toDateString(), $t->id])
            ->map(fn (Transaction $t) => $this->present($t, $t->category))
            ->values();

        return array_values($pending->concat($paidNow)
            ->groupBy($belongs)
            ->sortKeysDesc()
            ->map(function (Collection $items, string $month) use ($byDate, $currency) {
                $planned = $items->filter(fn (Transaction $t) => $t->status === TransactionStatus::Planned);
                $paid = $items->filter(fn (Transaction $t) => $t->status === TransactionStatus::Confirmed);

                $paidMinor = $this->sum($paid, TransactionStatus::Confirmed);

                return [
                    'month' => $month,
                    'pending_total' => Money::toDecimal($this->sum($planned, TransactionStatus::Planned), $currency),
                    'paid_total' => Money::toDecimal($paidMinor, $currency),
                    'paid_minor' => $paidMinor,
                    'pending' => $byDate($planned),
                    'paid' => $byDate($paid),
                ];
            })
            ->all());
    }

    /**
     * Los cobros del mes que viene: lo que falta por cobrar (con los
     * adelantos ya recibidos), lo cobrado entero antes de tiempo y lo
     * quitado. Los adelantos se ven dentro de su cobro, no sueltos.
     *
     * @return array{month: string, pending_total: string, collected_total: string, pending: Collection<int, array<string, mixed>>, collected: Collection<int, array<string, mixed>>, omitted: Collection<int, array<string, mixed>>}
     */
    private function upcoming(User $user, CarbonImmutable $from, CarbonImmutable $until): array
    {
        $currency = (string) $user->currency;
        $items = $this->movements($user, TransactionKind::Income)
            ->whereNull('part_of_id')
            ->where(fn (Builder $q) => $this->belongsBetween($q, $from, $until))
            ->with('category:id,name,icon,color')
            ->orderByRaw('COALESCE(occurrence_on, occurred_on)')
            ->orderBy('id')
            ->get();
        $omitted = Transaction::query()->ownedBy($user)
            ->where('kind', TransactionKind::Income->value)
            ->where('status', TransactionStatus::Planned->value)
            ->whereNotNull('voided_at')
            ->where('void_reason', Transaction::OMITTED)
            ->where(fn (Builder $q) => $this->belongsBetween($q, $from, $until))
            ->with(['account:id,name', 'category:id,name,icon,color'])
            ->orderBy('occurred_on')
            ->get();

        $pending = $items->filter(fn (Transaction $t) => $t->status === TransactionStatus::Planned);
        $collected = $items->filter(fn (Transaction $t) => $t->status === TransactionStatus::Confirmed);
        // Los adelantos de cada cobro también están cobrados.
        $advanced = (int) $items->sum(fn (Transaction $t) => (int) ($t->parts_sum ?? 0));
        $present = fn (Collection $list) => $list->map(fn (Transaction $t) => $this->present($t, $t->category))->values();

        return [
            'month' => $from->format('Y-m'),
            'pending_total' => Money::toDecimal($this->sum($pending, TransactionStatus::Planned), $currency),
            'collected_total' => Money::toDecimal($this->sum($collected, TransactionStatus::Confirmed) + $advanced, $currency),
            'pending' => $present($pending),
            'collected' => $present($collected),
            'omitted' => $present($omitted),
        ];
    }

    /**
     * @return Builder<Transaction>
     */
    private function movements(User $user, TransactionKind $kind): Builder
    {
        return Transaction::query()->ownedBy($user)
            ->where('kind', $kind->value)
            ->whereNull('voided_at')
            // Para decir «Adelanto de tu Nómina del 1 dic» y, en lo
            // pendiente, cuánto se ha cobrado ya de ello.
            ->with([
                'account:id,name',
                'partOf:id,concept,occurrence_on,occurred_on',
                // Los adelantos de una nómina, con su fecha: así la nómina se
                // ve entera en un solo sitio.
                'parts' => fn ($q) => $q->whereNull('voided_at')
                    ->select(['id', 'part_of_id', 'amount', 'currency', 'occurred_on'])
                    ->orderBy('occurred_on'),
            ])
            ->withSum(['parts as parts_sum' => fn (Builder $q) => $q->whereNull('voided_at')], 'amount');
    }

    /**
     * Movimientos de un mes. Los gastos, en el mes al que pertenecen (el
     * alquiler de noviembre pagado el 2 de diciembre es de noviembre); los
     * ingresos, en el mes en que llegó el dinero, como en Inicio y «Mis
     * meses»: un adelanto de la nómina de diciembre cobrado en noviembre
     * entró en noviembre. Lo pendiente tiene su fecha prevista en los dos
     * casos.
     *
     * @param  Builder<Transaction>  $query
     */
    private function inMonth(Builder $query, TransactionKind $kind, CarbonImmutable $from, CarbonImmutable $until): void
    {
        if ($kind === TransactionKind::Income) {
            $query->where('occurred_on', '>=', $from->toDateString())
                ->where('occurred_on', '<', $until->toDateString());

            return;
        }

        $this->belongsBetween($query, $from, $until);
    }

    /**
     * El mes al que pertenece: su fecha prevista si la tenía; si no, el día
     * en que ocurrió. Desde $from (incluido) hasta $until (sin incluir).
     *
     * @param  Builder<Transaction>  $query
     */
    private function belongsBetween(Builder $query, CarbonImmutable $from, CarbonImmutable $until): void
    {
        $query
            ->whereRaw('COALESCE(occurrence_on, occurred_on) >= ?', [$from->toDateString()])
            ->whereRaw('COALESCE(occurrence_on, occurred_on) < ?', [$until->toDateString()]);
    }

    /**
     * @param  Collection<int, Transaction>  $items
     */
    private function sum(Collection $items, TransactionStatus $status): int
    {
        return (int) $items->filter(fn (Transaction $t) => $t->status === $status)->sum('amount');
    }

    /**
     * @return array<string, mixed>
     */
    private function present(Transaction $t, ?Category $category): array
    {
        $confirmed = $t->status === TransactionStatus::Confirmed;
        $fromDebt = $t->debt_id !== null || $t->debt_payment_id !== null;

        return [
            'id' => $t->id,
            'kind' => $t->kind->value,
            'status' => $t->status->value,
            'concept' => $t->concept,
            'amount' => Money::toDecimal($t->amount, $t->currency),
            'currency' => $t->currency,
            'occurred_on' => $t->occurred_on->toDateString(),
            // Fecha prevista (la del mes al que pertenece), si la tenía.
            'planned_on' => $t->occurrence_on?->toDateString(),
            'due_on' => $t->due_on?->toDateString(),
            'nature' => $t->nature?->value,
            'spending_type' => $t->spending_type?->value,
            'notes' => $t->notes,
            'voided' => false,
            'void_reason' => null,
            'debt_managed' => $fromDebt,
            'recurring' => $t->recurring_rule_id !== null,
            // «No lo he pagado»: solo lo que estaba previsto y se marcó como
            // hecho (las cuotas de deudas se deshacen desde la deuda).
            'can_unconfirm' => $confirmed && $t->occurrence_on !== null && ! $fromDebt,
            // Adelanto o parte de un cobro o pago previsto (la nómina).
            'part_of' => $t->partOf !== null ? [
                'concept' => $t->partOf->concept,
                'date' => ($t->partOf->occurrence_on ?? $t->partOf->occurred_on)->toDateString(),
            ] : null,
            // En lo pendiente: lo que ya se ha cobrado o pagado de ello.
            'parts_paid' => (int) ($t->parts_sum ?? 0) > 0
                ? Money::toDecimal((int) $t->parts_sum, $t->currency)
                : null,
            // Cada adelanto con su fecha («607,43 € el 20 nov»).
            'parts' => $t->relationLoaded('parts')
                ? $t->parts->map(fn (Transaction $p) => [
                    'amount' => Money::toDecimal($p->amount, $p->currency),
                    'date' => $p->occurred_on->toDateString(),
                ])->values()->all()
                : [],
            // Pago o cobro habitual: al borrarlo no desaparece, vuelve a
            // estar pendiente (o se quita de ese mes y se puede recuperar).
            'omitted' => $t->isOmitted(),
            'account' => ['id' => $t->account->id, 'name' => $t->account->name],
            'category' => $category
                ? ['id' => $category->id, 'name' => $category->name, 'icon' => $category->icon, 'color' => $category->color]
                : null,
            'transfer' => null,
        ];
    }
}
