<script setup vapor lang="ts">
import UButton from "@nuxt/ui/components/Button.vue";
import { onMounted, ref, useId, useTemplateRef } from "vue";

const props = defineProps<{ initialName?: string; disabled?: boolean }>();
const emit = defineEmits<{ save: [name: string]; cancel: [] }>();
const name = ref(props.initialName ?? "");
const invalid = ref(false);
const input = useTemplateRef("input");
const id = useId();
const errorId = `${id}-error`;
onMounted(() => input.value?.focus());

function submit() {
  if (props.disabled) return;
  const trimmed = name.value.trim();
  invalid.value = !trimmed;
  if (trimmed) emit("save", trimmed);
  else input.value?.focus();
}
</script>

<template>
  <form class="space-y-2" @submit.prevent="submit">
    <label :for="id" class="block text-sm font-medium">プレイリスト名</label>
    <input
      :id="id"
      ref="input"
      v-model="name"
      :readonly="disabled"
      :aria-invalid="invalid || undefined"
      :aria-describedby="invalid ? errorId : undefined"
      class="min-h-11 w-full rounded-md border border-default bg-default px-3"
      @input="invalid = false"
    />
    <p v-if="invalid" :id="errorId" class="text-sm text-error" role="alert">
      プレイリスト名を入力してください。
    </p>
    <div class="flex flex-wrap gap-2">
      <UButton type="submit" class="min-h-11" :disabled="disabled">
        {{ initialName === undefined ? "作成" : "保存" }}
      </UButton>
      <UButton
        type="button"
        color="neutral"
        variant="ghost"
        class="min-h-11"
        @click="emit('cancel')"
      >
        キャンセル
      </UButton>
    </div>
  </form>
</template>
