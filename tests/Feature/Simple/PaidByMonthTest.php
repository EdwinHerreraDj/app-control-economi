<?php

use App\Actions\Finance\SeedDefaultCategories;
use App\Enums\TransactionKind;
use App\Enums\TransactionStatus;
use App\Finance\MoneyOverview;
use App\Finance\MonthSummary;
use App\Models\Account;
use App\Models\Transaction;
use App\Models\User;
use Carbon\CarbonImmutable;
use Illuminate\Support\Str;
use Inertia\Testing\AssertableInertia as Assert;

/**
 * Pagos de un mes hechos al mes siguiente (con la nómina de principios de
 * mes), deshacer un «Ya lo pagué» y cobrar la nómina sin duplicarla.
 */
beforeEach(function () {
    $this->travelTo(CarbonImmutable::parse('2026-11-20 12:00:00', 'Europe/Madrid'));
    $this->user = User::factory()->create(['currency' => 'EUR', 'timezone' => 'Europe/Madrid']);
    app(SeedDefaultCategories::class)->handle($this->user);

    $this->actingAs($this->user)->post(route('setup.money'), ['bank' => '1000'])->assertSessionHasNoErrors();
    $this->post(route('setup.incomes'), ['items' => [
        ['concept' => 'Nómina', 'amount' => '1400', 'frequency' => 'monthly', 'next_on' => '2026-12-01'],
    ]])->assertSessionHasNoErrors();
    $this->post(route('setup.payments'), ['items' => [
        ['concept' => 'Internet', 'amount' => '35', 'frequency' => 'monthly', 'next_on' => '2026-11-28'],
        ['concept' => 'Alquiler', 'amount' => '450', 'frequency' => 'monthly', 'next_on' => '2026-11-30'],
    ]])->assertSessionHasNoErrors();

    // Hoy es 2 de diciembre: la nómina ha llegado y con ella se pagan cosas
    // de noviembre.
    $this->travelTo(CarbonImmutable::parse('2026-12-02 10:00:00', 'Europe/Madrid'));
});

function planned(string $concept, string $date): Transaction
{
    return Transaction::query()->where('user_id', test()->user->id)
        ->where('concept', $concept)->whereDate('occurrence_on', $date)->sole();
}

function available(): string
{
    return app(MoneyOverview::class)->forUser(test()->user)['available'];
}

test('a payment marked as paid by mistake can be marked as pending again', function () {
    $rent = planned('Alquiler', '2026-11-30');

    $this->post(route('transactions.confirm', $rent), ['occurred_on' => '2026-12-02'])->assertSessionHasNoErrors();
    expect(available())->toBe('550.00')
        ->and($rent->refresh()->occurred_on->toDateString())->toBe('2026-12-02');

    $this->post(route('transactions.unconfirm', $rent))->assertSessionHasNoErrors();

    $rent->refresh();
    $overview = app(MoneyOverview::class)->forUser($this->user);
    expect($rent->status)->toBe(TransactionStatus::Planned)
        // Vuelve a su fecha prevista, no a la del día en que se marcó.
        ->and($rent->occurred_on->toDateString())->toBe('2026-11-30')
        ->and($rent->amount)->toBe(45000)
        ->and(available())->toBe('1000.00')
        ->and(collect($overview['upcoming']['payments'])->firstWhere('concept', 'Alquiler'))
        ->toMatchArray(['date' => '2026-11-30', 'overdue' => true]);

    // Se puede volver a pagar y no se genera otro alquiler de noviembre.
    $this->post(route('transactions.confirm', $rent), ['amount' => '450'])->assertSessionHasNoErrors();
    expect(Transaction::query()->where('concept', 'Alquiler')->whereDate('occurrence_on', '2026-11-30')->count())->toBe(1);
});

test('a one-off pending payment keeps its planned date when paid and when undone', function () {
    $this->post(route('transactions.store'), [
        'kind' => 'expense', 'uuid' => (string) Str::uuid(),
        'account_id' => Account::query()->where('user_id', $this->user->id)->value('id'),
        'category_id' => $this->user->categories()->where('name', 'Salud')->value('id'),
        'amount' => '60', 'occurred_on' => '2026-11-25', 'status' => 'planned', 'concept' => 'Dentista',
    ])->assertSessionHasNoErrors();
    $dentist = Transaction::query()->where('concept', 'Dentista')->sole();

    $this->post(route('transactions.confirm', $dentist), ['occurred_on' => '2026-12-02'])->assertSessionHasNoErrors();
    expect($dentist->refresh()->occurrence_on?->toDateString())->toBe('2026-11-25');

    $this->post(route('transactions.unconfirm', $dentist))->assertSessionHasNoErrors();
    expect($dentist->refresh()->status)->toBe(TransactionStatus::Planned)
        ->and($dentist->occurred_on->toDateString())->toBe('2026-11-25');
});

test('nobody can undo someone else payment and debt payments are undone from the debt', function () {
    $rent = planned('Alquiler', '2026-11-30');
    $this->post(route('transactions.confirm', $rent))->assertSessionHasNoErrors();

    $other = User::factory()->create();
    $this->actingAs($other)->post(route('transactions.unconfirm', $rent))->assertNotFound();
    expect($rent->refresh()->status)->toBe(TransactionStatus::Confirmed);

    $debtMovement = Transaction::factory()->for(Account::query()->where('user_id', $this->user->id)->firstOrFail())->create([
        'user_id' => $this->user->id, 'kind' => TransactionKind::DebtOut, 'amount' => 5000,
        'occurred_on' => '2026-12-01', 'occurrence_on' => '2026-12-01', 'status' => TransactionStatus::Confirmed,
        'category_id' => null,
    ]);
    $this->actingAs($this->user)->post(route('transactions.unconfirm', $debtMovement))->assertSessionHasErrors('transaction');
    expect($debtMovement->refresh()->status)->toBe(TransactionStatus::Confirmed);
});

test('expenses count in the month they belong to, even when paid the next month', function () {
    $this->post(route('transactions.confirm', planned('Alquiler', '2026-11-30')), ['occurred_on' => '2026-12-02'])
        ->assertSessionHasNoErrors();
    $this->post(route('transactions.store'), [
        'kind' => 'expense', 'uuid' => (string) Str::uuid(),
        'account_id' => Account::query()->where('user_id', $this->user->id)->value('id'),
        'category_id' => $this->user->categories()->where('name', 'Alimentación')->value('id'),
        'amount' => '80', 'occurred_on' => '2026-12-01', 'status' => 'confirmed', 'concept' => 'Supermercado',
    ])->assertSessionHasNoErrors();

    // Diciembre: solo lo de diciembre; noviembre aparece aparte con lo que
    // queda (internet) y lo que se ha pagado ahora (el alquiler).
    $this->get(route('expenses.index'))->assertInertia(fn (Assert $page) => $page
        ->where('month', '2026-12')
        ->where('total', '80.00')
        ->where('paidFromEarlier', '450.00')
        ->has('earlier', 1)
        ->where('earlier.0.month', '2026-11')
        ->where('earlier.0.pending_total', '35.00')
        ->where('earlier.0.pending.0.concept', 'Internet')
        ->where('earlier.0.paid_total', '450.00')
        ->where('earlier.0.paid.0.concept', 'Alquiler')
        ->where('earlier.0.paid.0.occurred_on', '2026-12-02')
        ->where('earlier.0.paid.0.planned_on', '2026-11-30')
        ->where('earlier.0.paid.0.can_unconfirm', true)
        ->missing('earlier.0.paid_minor'));

    // Noviembre: el alquiler suma allí, con el día en que se pagó.
    $this->get(route('expenses.index', ['month' => '2026-11']))->assertInertia(fn (Assert $page) => $page
        ->where('total', '450.00')
        ->where('pending', '35.00')
        ->where('earlier', [])
        ->where('groups.0.name', 'Vivienda')
        ->where('groups.0.movements.0.occurred_on', '2026-12-02'));
});

test('quick expenses without a planned date cannot be undone, only edited or deleted', function () {
    $this->post(route('transactions.store'), [
        'kind' => 'expense', 'uuid' => (string) Str::uuid(),
        'account_id' => Account::query()->where('user_id', $this->user->id)->value('id'),
        'category_id' => $this->user->categories()->where('name', 'Restaurantes')->value('id'),
        'amount' => '4', 'occurred_on' => '2026-12-02', 'status' => 'confirmed', 'concept' => 'Cerveza',
    ])->assertSessionHasNoErrors();

    $this->get(route('expenses.index'))->assertInertia(fn (Assert $page) => $page
        ->where('groups.0.name', 'Restaurantes')
        ->where('groups.0.movements.0.can_unconfirm', false));
});

test('the salary is completed with extras instead of being recorded twice', function () {
    $salary = planned('Nómina', '2026-12-01');

    $this->post(route('transactions.confirm', $salary), ['amount' => '1650', 'occurred_on' => '2026-12-02', 'partial' => false])
        ->assertSessionHasNoErrors();

    expect($salary->refresh()->status)->toBe(TransactionStatus::Confirmed)
        ->and($salary->amount)->toBe(165000)
        ->and(Transaction::query()->where('kind', 'income')->where('status', 'confirmed')->count())->toBe(1)
        ->and(available())->toBe('2650.00');

    $this->get(route('incomes.index'))->assertInertia(fn (Assert $page) => $page
        ->where('total', '1650.00')
        ->where('groups.0.name', 'Nómina'));
});

test('an advance counts in the month it arrived, linked to its salary', function () {
    $this->travelTo(CarbonImmutable::parse('2026-11-24 10:00:00', 'Europe/Madrid'));
    $salary = planned('Nómina', '2026-12-01');

    $this->post(route('transactions.confirm', $salary), ['amount' => '300', 'partial' => true])->assertSessionHasNoErrors();

    $advance = Transaction::query()->where('concept', 'Nómina')->where('status', 'confirmed')->sole();
    expect($advance->occurred_on->toDateString())->toBe('2026-11-24')
        ->and($advance->occurrence_on?->toDateString())->toBe('2026-12-01');

    $this->travelTo(CarbonImmutable::parse('2026-12-02 10:00:00', 'Europe/Madrid'));
    $this->post(route('transactions.confirm', $salary), ['amount' => '1100', 'partial' => true])->assertSessionHasNoErrors();

    // Los ingresos cuentan el día en que llega el dinero: el adelanto entró
    // en noviembre y el resto en diciembre. La nómina dice lo adelantado.
    $this->get(route('incomes.index'))->assertInertia(fn (Assert $page) => $page
        ->where('total', '1100.00')
        ->where('pending', '0.00')
        ->where('groups.0.movements.0.parts', [['amount' => '300.00', 'date' => '2026-11-24']]));
    $this->get(route('incomes.index', ['month' => '2026-11']))->assertInertia(fn (Assert $page) => $page
        ->where('total', '300.00')
        ->where('groups.0.movements.0.part_of', ['concept' => 'Nómina', 'date' => '2026-12-01']));
});

test('paying only part of a bill leaves the rest pending, in its month', function () {
    $rent = planned('Alquiler', '2026-11-30');

    $this->post(route('transactions.confirm', $rent), ['amount' => '200', 'occurred_on' => '2026-12-02', 'partial' => true])
        ->assertSessionHasNoErrors();

    $part = Transaction::query()->where('concept', 'Alquiler')->where('status', 'confirmed')->sole();
    expect($rent->refresh()->status)->toBe(TransactionStatus::Planned)
        ->and($rent->amount)->toBe(25000)
        ->and($part->amount)->toBe(20000)
        ->and($part->occurrence_on?->toDateString())->toBe('2026-11-30')
        ->and(available())->toBe('800.00')
        // En «Mis meses» cuenta como pago habitual, como el resto del recibo.
        ->and(app(MonthSummary::class)->forMonth($this->user, CarbonImmutable::parse('2026-12-01'))['habitual'])->toBe('200.00');

    $this->get(route('expenses.index', ['month' => '2026-11']))->assertInertia(fn (Assert $page) => $page
        ->where('total', '200.00')
        // Lo que falta del alquiler más internet, que sigue pendiente.
        ->where('pending', '285.00'));

    // El resto se paga después y el alquiler de noviembre queda completo.
    $this->post(route('transactions.confirm', $rent), ['amount' => '250', 'partial' => true])->assertSessionHasNoErrors();
    expect($rent->refresh()->status)->toBe(TransactionStatus::Confirmed)
        ->and(available())->toBe('550.00');
});

test('a bill that cost less is paid in full with the real amount', function () {
    $internet = planned('Internet', '2026-11-28');

    $this->post(route('transactions.confirm', $internet), ['amount' => '30', 'partial' => false])->assertSessionHasNoErrors();

    expect($internet->refresh()->status)->toBe(TransactionStatus::Confirmed)
        ->and($internet->amount)->toBe(3000)
        ->and(Transaction::query()->where('concept', 'Internet')->whereDate('occurrence_on', '2026-11-28')->count())->toBe(1);
});

test('the quick form offers the payments of the whole month', function () {
    $pending = collect($this->getJson(route('quick-add.data'))->assertOk()->json('pending'))
        ->where('kind', 'expense');

    // Hoy es 2 de diciembre: el alquiler del 30 ya se puede pagar con la
    // nómina, y lo atrasado de noviembre sigue ahí.
    expect($pending->where('concept', 'Alquiler')->pluck('date')->all())->toBe(['2026-11-30', '2026-12-30'])
        ->and($pending->where('concept', 'Internet')->pluck('date')->all())->toBe(['2026-11-28', '2026-12-28']);
});

test('the quick form says which pending incomes are habitual', function () {
    $pending = collect($this->getJson(route('quick-add.data'))->assertOk()->json('pending'));

    expect($pending->firstWhere('concept', 'Nómina'))->toMatchArray(['recurring' => true]);
});
