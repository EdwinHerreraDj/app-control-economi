<?php

use App\Actions\Finance\SeedDefaultCategories;
use App\Finance\MoneyHistory;
use App\Finance\MoneyOverview;
use App\Models\Account;
use App\Models\Transaction;
use App\Models\User;
use Carbon\CarbonImmutable;
use Illuminate\Support\Str;
use Inertia\Testing\AssertableInertia as Assert;

/**
 * «¿De dónde sale tu dinero?»: del saldo con el que se empezó a «Tienes para
 * gastar», movimiento a movimiento y sin que falte ni sobre un céntimo.
 */
beforeEach(function () {
    $this->travelTo(CarbonImmutable::parse('2026-11-10 12:00:00', 'Europe/Madrid'));
    $this->user = User::factory()->create(['currency' => 'EUR', 'timezone' => 'Europe/Madrid']);
    app(SeedDefaultCategories::class)->handle($this->user);
    $this->actingAs($this->user)->post(route('setup.money'), ['bank' => '500', 'cash' => '50', 'savings' => '1000'])
        ->assertSessionHasNoErrors();

    $this->bank = Account::query()->where('name', 'Banco')->sole();
    $this->cash = Account::query()->where('name', 'Efectivo')->sole();
    $this->savings = Account::query()->where('name', 'Ahorros')->sole();
});

function record(string $kind, string $amount, string $date, string $concept, ?Account $account = null, string $status = 'confirmed'): void
{
    $category = $kind === 'income' ? 'Nómina' : 'Alimentación';

    test()->post(route('transactions.store'), [
        'kind' => $kind, 'uuid' => (string) Str::uuid(),
        'account_id' => ($account ?? test()->bank)->id,
        'category_id' => test()->user->categories()->where('name', $category)->value('id'),
        'amount' => $amount, 'occurred_on' => $date, 'status' => $status, 'concept' => $concept,
    ])->assertSessionHasNoErrors();
}

function move(Account $from, Account $to, string $amount, string $date): void
{
    test()->post(route('transfers.store'), [
        'from_account_id' => $from->id, 'to_account_id' => $to->id, 'amount' => $amount,
        'occurred_on' => $date, 'status' => 'confirmed', 'concept' => 'Movimiento',
    ])->assertSessionHasNoErrors();
}

test('the history starts with the initial money and ends exactly in what you have to spend', function () {
    record('income', '607.43', '2026-11-20', 'Adelanto nómina');
    record('expense', '200', '2026-11-21', 'Supermercado');
    record('expense', '30', '2026-11-25', 'Mercado', $this->cash);
    record('expense', '99', '2026-12-01', 'Previsto', status: 'planned'); // aún no cuenta
    $this->travelTo(CarbonImmutable::parse('2026-12-02 10:00:00', 'Europe/Madrid'));
    record('expense', '80.40', '2026-12-01', 'Compra');

    $history = app(MoneyHistory::class)->forUser($this->user);
    $available = app(MoneyOverview::class)->forUser($this->user)['available'];

    expect($history['available'])->toBe($available)
        ->and($available)->toBe('847.03')
        // Los ahorros no son dinero para gastar.
        ->and($history['initial'])->toBe('550.00')
        ->and(array_column($history['months'], 'month'))->toBe(['2026-12', '2026-11'])
        ->and($history['months'][1])->toMatchArray([
            'start' => '550.00', 'in' => '607.43', 'out' => '230.00', 'end' => '927.43',
        ])
        ->and($history['months'][0])->toMatchArray([
            'start' => '927.43', 'in' => '0.00', 'out' => '80.40', 'end' => '847.03',
        ])
        // Lo más reciente primero, con lo que quedaba después de cada uno.
        ->and(array_map(fn ($row) => [$row['concept'], $row['after']], $history['months'][1]['rows']))->toBe([
            ['Mercado', '927.43'],
            ['Supermercado', '957.43'],
            ['Adelanto nómina', '1157.43'],
        ]);
});

test('moving money to savings shows, moving it between spending accounts does not', function () {
    move($this->bank, $this->savings, '100', '2026-11-12');
    move($this->bank, $this->cash, '40', '2026-11-13');

    $history = app(MoneyHistory::class)->forUser($this->user);
    $rows = $history['months'][0]['rows'];

    expect($rows)->toHaveCount(1)
        ->and($rows[0])->toMatchArray(['detail' => 'Guardado en Ahorros', 'sign' => -1, 'amount' => '100.00', 'after' => '450.00'])
        ->and($history['available'])->toBe(app(MoneyOverview::class)->forUser($this->user)['available']);
});

test('an advance says which salary it belongs to and can be fixed from the history', function () {
    $this->post(route('setup.incomes'), ['items' => [
        ['concept' => 'Nómina', 'amount' => '1300', 'frequency' => 'monthly', 'next_on' => '2026-12-01'],
    ]])->assertSessionHasNoErrors();
    $salary = Transaction::query()->where('concept', 'Nómina')->whereDate('occurrence_on', '2026-12-01')->sole();
    $this->post(route('transactions.confirm', $salary), ['amount' => '607.43', 'occurred_on' => '2026-11-20', 'partial' => true])
        ->assertSessionHasNoErrors();

    $this->get(route('money.history'))->assertOk()->assertInertia(fn (Assert $page) => $page
        ->component('money/history')
        ->where('history.months.0.rows.0.detail', 'Adelanto de tu Nómina')
        ->where('history.months.0.rows.0.detail_date', '2026-12-01')
        ->where('history.months.0.rows.0.movement.concept', 'Nómina')
        ->has('categories')
        ->has('accounts'));
});

test('the history only shows the person own money', function () {
    $other = User::factory()->create(['currency' => 'EUR']);
    app(SeedDefaultCategories::class)->handle($other);
    $foreign = Account::factory()->for($other)->create(['initial_balance' => 999900]);
    Transaction::factory()->for($foreign)->create(['user_id' => $other->id, 'amount' => 5000, 'occurred_on' => '2026-11-10']);

    $history = app(MoneyHistory::class)->forUser($this->user);

    expect($history['initial'])->toBe('550.00')
        ->and($history['months'])->toBe([]);
});
