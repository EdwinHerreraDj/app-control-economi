<?php

namespace App\Http\Controllers;

use App\Finance\MoneyHistory;
use App\Models\Account;
use App\Models\Category;
use App\Models\User;
use Illuminate\Http\Request;
use Inertia\Inertia;
use Inertia\Response;

/**
 * «¿De dónde sale tu dinero?»: el dinero para gastar, movimiento a
 * movimiento, desde el saldo con el que se empezó hasta hoy.
 */
class MoneyHistoryController extends Controller
{
    public function __invoke(Request $request, MoneyHistory $history): Response
    {
        /** @var User $user */
        $user = $request->user();

        return Inertia::render('money/history', [
            'history' => $history->forUser($user),
            // Para editar un movimiento desde aquí con el formulario de siempre.
            'accounts' => Account::query()->ownedBy($user)->orderBy('name')->get(['id', 'name', 'archived_at'])
                ->map(fn (Account $a) => ['id' => $a->id, 'name' => $a->name, 'archived' => $a->isArchived()]),
            'categories' => Category::query()->ownedBy($user)->orderBy('name')->get(['id', 'kind', 'name', 'icon', 'color', 'archived_at'])
                ->map(fn (Category $c) => [
                    'id' => $c->id, 'kind' => $c->kind->value, 'name' => $c->name,
                    'icon' => $c->icon, 'color' => $c->color, 'archived' => $c->isArchived(),
                ]),
            'today' => $user->today()->toDateString(),
        ]);
    }
}
