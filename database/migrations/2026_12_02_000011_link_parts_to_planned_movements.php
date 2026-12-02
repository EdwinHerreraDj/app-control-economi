<?php

use Carbon\CarbonImmutable;
use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

return new class extends Migration
{
    /**
     * Una parte (un adelanto de la nómina, la mitad de un recibo) queda
     * enlazada al cobro o pago previsto del que sale: al borrarla o
     * deshacerla, su importe vuelve a lo que falta.
     *
     * Solo añade una columna y enlaza las partes que ya existían: no borra ni
     * cambia importes.
     */
    public function up(): void
    {
        Schema::table('transactions', function (Blueprint $table) {
            $table->foreignId('part_of_id')->nullable()->after('recurring_rule_id')
                ->constrained('transactions')->nullOnDelete();
        });

        // Partes apuntadas antes de existir el enlace: llevan la nota «Parte
        // de {concepto} del dd/mm/aaaa» y, las más recientes, la fecha
        // prevista en occurrence_on.
        $parts = DB::table('transactions')
            ->whereNull('recurring_rule_id')
            ->whereNull('part_of_id')
            ->where('notes', 'like', 'Parte de %')
            ->get(['id', 'user_id', 'kind', 'category_id', 'concept', 'notes', 'occurrence_on']);

        foreach ($parts as $part) {
            $date = $part->occurrence_on !== null
                ? CarbonImmutable::parse($part->occurrence_on)->toDateString()
                : $this->dateFromNote((string) $part->notes);

            if ($date === null) {
                continue;
            }

            $parentId = DB::table('transactions')
                ->where('user_id', $part->user_id)
                ->where('kind', $part->kind)
                ->where('concept', $part->concept)
                ->whereNotNull('recurring_rule_id')
                ->whereDate('occurrence_on', $date)
                ->value('id');

            if ($parentId !== null) {
                DB::table('transactions')->where('id', $part->id)->update([
                    'part_of_id' => $parentId,
                    'occurrence_on' => $date,
                ]);
            }
        }
    }

    public function down(): void
    {
        Schema::table('transactions', function (Blueprint $table) {
            $table->dropConstrainedForeignId('part_of_id');
        });
    }

    private function dateFromNote(string $note): ?string
    {
        if (preg_match('/del (\d{2})\/(\d{2})\/(\d{4})$/', $note, $m) !== 1) {
            return null;
        }

        return "{$m[3]}-{$m[2]}-{$m[1]}";
    }
};
