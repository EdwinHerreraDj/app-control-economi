<?php

namespace App\Finance;

use App\Enums\AccountType;
use App\Enums\TransactionKind;
use App\Enums\TransactionStatus;
use App\Models\Account;
use App\Models\Transaction;
use App\Models\User;
use App\Support\Money;
use Carbon\CarbonImmutable;
use Illuminate\Support\Collection;

/**
 * «¿De dónde sale tu dinero?»: el dinero para gastar, paso a paso.
 *
 * Parte del saldo con el que se empezó en las cuentas para gastar (las que
 * no son de ahorro y no están archivadas) y recorre cada movimiento ya
 * hecho, con lo que quedaba después de él. Termina exactamente en «Tienes
 * para gastar»: si algo no cuadra con el banco, aquí se ve qué movimiento
 * sobra o falta.
 *
 * Las transferencias entre dos cuentas para gastar no cambian el total y no
 * se muestran; las que van o vienen de los ahorros, sí. Todo en céntimos.
 */
class MoneyHistory
{
    /** Meses con detalle; lo anterior se resume en el saldo de partida. */
    public const MONTHS = 24;

    /**
     * @return array<string, mixed>
     */
    public function forUser(User $user): array
    {
        $currency = (string) $user->currency;
        $money = fn (int $minor) => Money::toDecimal($minor, $currency);

        $accounts = Account::query()->ownedBy($user)->active()
            ->where('type', '!=', AccountType::Savings->value)
            ->orderBy('id')
            ->get();
        $ids = $accounts->pluck('id')->all();
        $initial = (int) $accounts->sum('initial_balance');
        $startedOn = $accounts->min('created_at');

        $movements = Transaction::query()->ownedBy($user)
            ->whereIn('account_id', $ids)
            ->where('status', TransactionStatus::Confirmed->value)
            ->whereNull('voided_at')
            ->with([
                'account:id,name',
                'category:id,name,icon,color',
                'partOf:id,concept,occurrence_on,occurred_on',
                'transfer.fromAccount:id,name,type',
                'transfer.toAccount:id,name,type',
            ])
            ->orderBy('occurred_on')
            ->orderBy('id')
            ->get()
            // Entre dos cuentas para gastar el total no cambia.
            ->reject(fn (Transaction $t) => $t->kind->isTransfer() && $t->transfer !== null
                && in_array($t->transfer->from_account_id, $ids, true)
                && in_array($t->transfer->to_account_id, $ids, true))
            ->values();

        // Saldo después de cada movimiento.
        $balance = $initial;
        $rows = $movements->map(function (Transaction $t) use (&$balance, $accounts) {
            $signed = $t->kind->sign() * $t->amount;
            $balance += $signed;

            return ['t' => $t, 'signed' => $signed, 'after' => $balance, 'multiple' => $accounts->count() > 1];
        });

        $byMonth = $rows->groupBy(fn (array $row) => $row['t']->occurred_on->format('Y-m'))->sortKeys();
        $recent = $byMonth->keys()->slice(-self::MONTHS)->values();
        $hidden = $byMonth->keys()->diff($recent);

        // Lo de meses sin detalle se suma al saldo de partida.
        $opening = $initial + (int) $hidden->sum(fn (string $month) => $byMonth[$month]->sum('signed'));

        $start = $opening;
        $months = [];
        foreach ($recent as $month) {
            /** @var Collection<int, array{t: Transaction, signed: int, after: int, multiple: bool}> $items */
            $items = $byMonth[$month];
            $in = (int) $items->where('signed', '>', 0)->sum('signed');
            $out = (int) -$items->where('signed', '<', 0)->sum('signed');
            $end = $start + $in - $out;

            $months[] = [
                'month' => $month,
                'start' => $money($start),
                'in' => $money($in),
                'out' => $money($out),
                'end' => $money($end),
                // Lo más reciente primero, como en el banco.
                'rows' => $items->reverse()->map(fn (array $row) => $this->present($row, $money))->values()->all(),
            ];
            $start = $end;
        }

        return [
            'available' => $money($balance),
            'initial' => $money($initial),
            'opening' => $money($opening),
            'started_on' => $startedOn !== null ? CarbonImmutable::parse($startedOn)->setTimezone($user->timezone)->toDateString() : null,
            'has_older' => $hidden->isNotEmpty(),
            'accounts' => $accounts->map(fn (Account $a) => ['id' => $a->id, 'name' => $a->name, 'initial' => $money($a->initial_balance)])->all(),
            // Del más reciente al más antiguo.
            'months' => array_reverse($months),
        ];
    }

    /**
     * @param  array{t: Transaction, signed: int, after: int, multiple: bool}  $row
     * @param  callable(int): string  $money
     * @return array<string, mixed>
     */
    private function present(array $row, callable $money): array
    {
        $t = $row['t'];
        $transfer = $t->transfer;

        $detail = match (true) {
            $t->partOf !== null => ($t->kind === TransactionKind::Income ? 'Adelanto de tu ' : 'Parte de tu ')
                .$t->partOf->concept,
            $t->kind === TransactionKind::TransferOut && $transfer !== null => 'Guardado en '.$transfer->toAccount->name,
            $t->kind === TransactionKind::TransferIn && $transfer !== null => 'Sacado de '.$transfer->fromAccount->name,
            $t->kind === TransactionKind::DebtIn => 'Préstamo recibido',
            $t->kind === TransactionKind::DebtOut => 'Cuota de una deuda',
            $t->debt_payment_id !== null => 'Intereses de una cuota',
            default => $t->category?->name,
        };

        $editable = in_array($t->kind, [TransactionKind::Income, TransactionKind::Expense], true)
            && $t->debt_id === null && $t->debt_payment_id === null;

        return [
            'id' => $t->id,
            'kind' => $t->kind->value,
            'date' => $t->occurred_on->toDateString(),
            'concept' => $transfer->concept ?? $t->concept,
            'detail' => $detail,
            // Fecha de la nómina de la que es adelanto («… del 1 dic»).
            'detail_date' => $t->partOf !== null
                ? ($t->partOf->occurrence_on ?? $t->partOf->occurred_on)->toDateString()
                : null,
            'account' => $row['multiple'] ? $t->account->name : null,
            'category' => $t->category ? ['icon' => $t->category->icon, 'color' => $t->category->color] : null,
            'amount' => $money(abs($row['signed'])),
            'sign' => $row['signed'] >= 0 ? 1 : -1,
            'after' => $money($row['after']),
            // Ingresos y gastos se pueden editar o borrar desde aquí, con el
            // mismo formulario de siempre; lo demás, desde su apartado
            // (transferencias, deudas).
            'movement' => $editable ? [
                'id' => $t->id,
                'kind' => $t->kind->value,
                'status' => $t->status->value,
                'amount' => Money::toDecimal($t->amount, $t->currency),
                'currency' => $t->currency,
                'occurred_on' => $t->occurred_on->toDateString(),
                'due_on' => $t->due_on?->toDateString(),
                'nature' => $t->nature?->value,
                'concept' => $t->concept,
                'notes' => $t->notes,
                'voided' => false,
                'debt_managed' => false,
                'void_reason' => null,
                'account' => ['id' => $t->account->id, 'name' => $t->account->name],
                'category' => $t->category ? [
                    'id' => $t->category->id,
                    'name' => $t->category->name,
                    'icon' => $t->category->icon,
                    'color' => $t->category->color,
                ] : null,
                'transfer' => null,
            ] : null,
        ];
    }
}
