<?php

use App\Actions\Finance\SeedDefaultCategories;
use App\Enums\TransactionStatus;
use App\Finance\MoneyOverview;
use App\Models\Transaction;
use App\Models\User;
use Carbon\CarbonImmutable;
use Inertia\Testing\AssertableInertia as Assert;

/**
 * Nómina de 1.300 € el día 1 con un adelanto de 607,43 € cobrado en
 * noviembre: la nómina de diciembre queda con lo que falta y el adelanto
 * nunca se pierde ni se cuenta como dinero extra.
 */
beforeEach(function () {
    $this->travelTo(CarbonImmutable::parse('2026-11-15 12:00:00', 'Europe/Madrid'));
    $this->user = User::factory()->create(['currency' => 'EUR', 'timezone' => 'Europe/Madrid']);
    app(SeedDefaultCategories::class)->handle($this->user);

    $this->actingAs($this->user)->post(route('setup.money'), ['bank' => '500'])->assertSessionHasNoErrors();
    $this->post(route('setup.incomes'), ['items' => [
        ['concept' => 'Nómina', 'amount' => '1300', 'frequency' => 'monthly', 'next_on' => '2026-12-01'],
    ]])->assertSessionHasNoErrors();
    $this->post(route('setup.payments'), ['items' => [
        ['concept' => 'Alquiler', 'amount' => '450', 'frequency' => 'monthly', 'next_on' => '2026-12-05'],
        ['concept' => 'Luz', 'amount' => '60', 'frequency' => 'monthly', 'next_on' => '2026-12-15'],
    ]])->assertSessionHasNoErrors();

    // 20 de noviembre: adelanto de 607,43 € de la nómina de diciembre.
    $this->travelTo(CarbonImmutable::parse('2026-11-20 10:00:00', 'Europe/Madrid'));
    $this->salary = Transaction::query()->where('concept', 'Nómina')->whereDate('occurrence_on', '2026-12-01')->sole();
    $this->post(route('transactions.confirm', $this->salary), ['amount' => '607.43', 'partial' => true])
        ->assertSessionHasNoErrors();

    $this->travelTo(CarbonImmutable::parse('2026-12-02 10:00:00', 'Europe/Madrid'));
});

function advance(): Transaction
{
    return Transaction::query()->where('concept', 'Nómina')->where('status', 'confirmed')->sole();
}

test('the salary shows what is still to come and the advance is part of it', function () {
    expect(advance()->part_of_id)->toBe($this->salary->id)
        ->and($this->salary->refresh()->amount)->toBe(69257);

    // Diciembre: aún no ha entrado nada; la nómina dice lo adelantado y
    // cuándo, y lo que falta.
    $this->get(route('incomes.index'))->assertInertia(fn (Assert $page) => $page
        ->where('total', '0.00')
        ->where('pending', '692.57')
        ->where('groups.0.name', 'Nómina')
        ->where('groups.0.movements.0.status', 'planned')
        ->where('groups.0.movements.0.amount', '692.57')
        ->where('groups.0.movements.0.parts_paid', '607.43')
        ->where('groups.0.movements.0.parts', [['amount' => '607.43', 'date' => '2026-11-20']]));

    // Noviembre: el adelanto entró ese mes, como en el banco.
    $this->get(route('incomes.index', ['month' => '2026-11']))->assertInertia(fn (Assert $page) => $page
        ->where('total', '607.43')
        ->where('groups.0.movements.0.part_of', ['concept' => 'Nómina', 'date' => '2026-12-01']));
});

test('home says whether what you have plus what is still to come covers the month', function () {
    $overview = app(MoneyOverview::class)->forUser($this->user);

    // 500 + 607,43 del adelanto = 1.107,43 €; faltan 692,57 € de la nómina y
    // quedan 510 € de pagos este mes.
    expect($overview['available'])->toBe('1107.43')
        ->and($overview['until_payday'])->toMatchArray([
            'until' => '2026-12-31',
            'incomes' => '692.57',
            'to_pay' => '510.00',
            'left' => '1290.00',
        ])
        ->and(collect($overview['upcoming']['incomes'])->firstWhere('concept', 'Nómina'))
        ->toMatchArray(['amount' => '692.57', 'date' => '2026-12-01', 'overdue' => true]);
});

test('home separates what is left from last month and what this month has to pay', function () {
    // Algo de noviembre que aún no se ha pagado.
    $this->post(route('transactions.store'), [
        'kind' => 'expense',
        'account_id' => $this->salary->account_id,
        'category_id' => $this->user->categories()->where('name', 'Comunicaciones')->value('id'),
        'amount' => '35', 'occurred_on' => '2026-11-28', 'status' => 'planned', 'concept' => 'Internet',
    ])->assertSessionHasNoErrors();

    $balance = app(MoneyOverview::class)->forUser($this->user)['month_balance'];

    expect($balance)->toMatchArray([
        'month' => '2026-12',
        'available' => '1107.43',
        'to_collect' => '692.57',
        'left' => '1255.00',
    ])
        ->and($balance['incomes'][0])->toMatchArray(['concept' => 'Nómina', 'amount' => '692.57', 'parts_paid' => '607.43'])
        ->and($balance['previous']['total'])->toBe('35.00')
        ->and(array_column($balance['previous']['items'], 'concept'))->toBe(['Internet'])
        ->and($balance['current']['total'])->toBe('510.00')
        ->and(array_column($balance['current']['items'], 'concept'))->toBe(['Alquiler', 'Luz']);
});

test('the next salary card knows what was already collected in advance', function () {
    // Hoy, 2 de diciembre, la próxima nómina es la del 1 de enero.
    $january = Transaction::query()->where('concept', 'Nómina')->whereDate('occurrence_on', '2027-01-01')->sole();
    $this->post(route('transactions.confirm', $january), ['amount' => '300', 'partial' => true])->assertSessionHasNoErrors();

    $next = app(MoneyOverview::class)->forUser($this->user)['next_cycle'];
    expect($next)->toMatchArray([
        'payday' => '2027-01-01',
        'incomes' => '1000.00',
        'collected' => '300.00',
    ]);

    // Cobrada entera antes de tiempo: no queda nada por cobrar, pero sigue
    // habiendo ingresos fijos (la tarjeta no pide apuntarlos).
    $this->post(route('transactions.confirm', $january), ['amount' => '1000'])->assertSessionHasNoErrors();
    $next = app(MoneyOverview::class)->forUser($this->user)['next_cycle'];
    expect($next)->toMatchArray([
        'payday' => '2027-01-01',
        'incomes' => '0.00',
        'collected' => '1300.00',
    ]);
});

test('the next salary card explains where every figure comes from', function () {
    $january = Transaction::query()->where('concept', 'Nómina')->whereDate('occurrence_on', '2027-01-01')->sole();
    $this->post(route('transactions.confirm', $january), ['amount' => '150', 'partial' => true])->assertSessionHasNoErrors();

    $next = app(MoneyOverview::class)->forUser($this->user)['next_cycle'];
    expect($next['income_items'])->toHaveCount(1)
        ->and($next['income_items'][0])->toMatchArray(['concept' => 'Nómina', 'amount' => '1150.00', 'date' => '2027-01-01'])
        ->and($next['collected_items'])->toBe([[
            'concept' => 'Nómina', 'amount' => '150.00', 'date' => '2026-12-02', 'planned_on' => '2027-01-01', 'part' => true,
        ]])
        ->and($next['omitted_incomes'])->toBe([])
        ->and(array_column($next['items'], 'concept'))->toBe(['Alquiler', 'Luz']);

    // Quitada sin querer: se avisa para poder volver a ponerla.
    $this->delete(route('transactions.destroy', $january))->assertSessionHasNoErrors();
    $next = app(MoneyOverview::class)->forUser($this->user)['next_cycle'];
    expect($next['incomes'])->toBe('0.00')
        ->and($next['omitted_incomes'])->toBe([[
            'id' => $january->id, 'concept' => 'Nómina', 'amount' => '1150.00', 'date' => '2027-01-01',
        ]]);
});

test('incomes show the next salary with what was already advanced', function () {
    $january = Transaction::query()->where('concept', 'Nómina')->whereDate('occurrence_on', '2027-01-01')->sole();
    $this->post(route('transactions.confirm', $january), ['amount' => '150', 'partial' => true])->assertSessionHasNoErrors();

    $this->get(route('incomes.index'))->assertInertia(fn (Assert $page) => $page
        ->where('upcoming.month', '2027-01')
        ->where('upcoming.pending_total', '1150.00')
        ->where('upcoming.collected_total', '150.00')
        ->has('upcoming.pending', 1)
        ->where('upcoming.pending.0.id', $january->id)
        ->where('upcoming.pending.0.parts', [['amount' => '150.00', 'date' => '2026-12-02']])
        ->where('upcoming.collected', [])
        ->where('upcoming.omitted', [])
        // El adelanto entró en diciembre y se ve en diciembre.
        ->where('total', '150.00'));

    // Solo en el mes en curso y en Ingresos.
    $this->get(route('incomes.index', ['month' => '2026-11']))->assertInertia(fn (Assert $page) => $page->where('upcoming', null));
    $this->get(route('expenses.index'))->assertInertia(fn (Assert $page) => $page->where('upcoming', null));

    // Cobrada entera antes de tiempo: aparece como cobrada, con su adelanto.
    $this->post(route('transactions.confirm', $january), ['amount' => '1150'])->assertSessionHasNoErrors();
    $this->get(route('incomes.index'))->assertInertia(fn (Assert $page) => $page
        ->where('upcoming.pending_total', '0.00')
        ->where('upcoming.collected_total', '1300.00')
        ->where('upcoming.collected.0.id', $january->id));

    // Quitada: se puede volver a poner desde ahí.
    $this->post(route('transactions.unconfirm', $january))->assertSessionHasNoErrors();
    $this->delete(route('transactions.destroy', $january))->assertSessionHasNoErrors();
    $this->get(route('incomes.index'))->assertInertia(fn (Assert $page) => $page
        ->where('upcoming.pending', [])
        ->where('upcoming.omitted.0.id', $january->id));
});

test('deleting the advance gives its amount back to the salary', function () {
    $this->delete(route('transactions.destroy', advance()))->assertSessionHasNoErrors();

    expect($this->salary->refresh()->amount)->toBe(130000)
        ->and($this->salary->status)->toBe(TransactionStatus::Planned)
        ->and(Transaction::query()->where('concept', 'Nómina')->where('status', 'confirmed')->exists())->toBeFalse()
        ->and(app(MoneyOverview::class)->forUser($this->user)['available'])->toBe('500.00');

    // Se puede volver a apuntar como adelanto, sin que falte nada.
    $this->post(route('transactions.confirm', $this->salary), ['amount' => '607.43', 'occurred_on' => '2026-11-20', 'partial' => true])
        ->assertSessionHasNoErrors();
    expect($this->salary->refresh()->amount)->toBe(69257);
});

test('saying the advance did not arrive also gives it back', function () {
    $this->post(route('transactions.unconfirm', advance()))->assertSessionHasNoErrors();

    expect($this->salary->refresh()->amount)->toBe(130000)
        ->and(Transaction::query()->where('concept', 'Nómina')->count())->toBe(Transaction::query()->where('concept', 'Nómina')->where('status', 'planned')->count());
});

test('changing the advance amount changes what is still to come', function () {
    $advance = advance();
    $payload = fn (string $amount) => [
        'account_id' => $advance->account_id, 'category_id' => $advance->category_id, 'amount' => $amount,
        'occurred_on' => '2026-11-20', 'status' => 'confirmed', 'concept' => 'Nómina',
    ];

    $this->put(route('transactions.update', $advance), $payload('700'))->assertSessionHasNoErrors();
    expect($this->salary->refresh()->amount)->toBe(60000);

    // No puede pasar de la nómina entera.
    $this->put(route('transactions.update', $advance), $payload('1300'))->assertSessionHasErrors('amount');
    expect($this->salary->refresh()->amount)->toBe(60000)
        ->and($advance->refresh()->amount)->toBe(70000);
});

test('the rest of the salary closes it and nothing is counted twice', function () {
    $this->post(route('transactions.confirm', $this->salary), ['amount' => '692.57'])->assertSessionHasNoErrors();

    // En diciembre entra el resto; la nómina recuerda lo adelantado.
    $this->get(route('incomes.index'))->assertInertia(fn (Assert $page) => $page
        ->where('total', '692.57')
        ->where('pending', '0.00')
        ->where('groups.0.movements.0.parts', [['amount' => '607.43', 'date' => '2026-11-20']]));
    expect(app(MoneyOverview::class)->forUser($this->user)['available'])->toBe('1800.00');
});

test('deleting a collected salary puts it back as pending instead of losing it', function () {
    $this->post(route('transactions.confirm', $this->salary), ['amount' => '692.57'])->assertSessionHasNoErrors();

    $this->delete(route('transactions.destroy', $this->salary))->assertSessionHasNoErrors();

    expect($this->salary->refresh()->status)->toBe(TransactionStatus::Planned)
        ->and($this->salary->voided_at)->toBeNull()
        ->and($this->salary->amount)->toBe(69257);
});

test('a salary taken off a month can be put back', function () {
    $this->delete(route('transactions.destroy', $this->salary))->assertSessionHasNoErrors();
    expect($this->salary->refresh()->isOmitted())->toBeTrue();

    $this->get(route('incomes.index'))->assertInertia(fn (Assert $page) => $page
        ->where('pending', '0.00')
        ->where('omitted.0.concept', 'Nómina')
        ->where('omitted.0.amount', '692.57'));

    $this->post(route('transactions.restore', $this->salary))->assertSessionHasNoErrors();

    expect($this->salary->refresh()->isOmitted())->toBeFalse()
        ->and(app(MoneyOverview::class)->forUser($this->user)['until_payday']['incomes'])->toBe('692.57');

    // Solo se puede volver a poner lo que se quitó.
    $this->post(route('transactions.restore', $this->salary))->assertSessionHasErrors('transaction');
});

test('a salary lost by an old deletion comes back when opening the app', function () {
    // Antes, borrar el cobro de una nómina la eliminaba del todo.
    advance()->delete();
    $this->salary->delete();

    $this->get(route('dashboard'))->assertOk();

    $back = Transaction::query()->where('concept', 'Nómina')->whereDate('occurrence_on', '2026-12-01')->sole();
    expect($back->status)->toBe(TransactionStatus::Planned)
        ->and($back->amount)->toBe(130000);
});

test('nobody can put back someone else movement', function () {
    $this->delete(route('transactions.destroy', $this->salary))->assertSessionHasNoErrors();

    $this->actingAs(User::factory()->create())->post(route('transactions.restore', $this->salary))->assertNotFound();
    expect($this->salary->refresh()->isOmitted())->toBeTrue();
});
