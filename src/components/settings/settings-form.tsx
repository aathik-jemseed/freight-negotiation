"use client";

import { useTransition } from "react";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { useRouter } from "next/navigation";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  Form,
  FormControl,
  FormDescription,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from "@/components/ui/form";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { settingsSchema, type SettingsInput } from "@/lib/validations/settings";
import { updateSettings } from "@/app/settings/actions";

export function SettingsForm({
  defaultValues,
}: {
  defaultValues: SettingsInput;
}) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();

  const form = useForm({
    resolver: zodResolver(settingsSchema),
    defaultValues,
  });

  function onSubmit(values: SettingsInput) {
    startTransition(async () => {
      const result = await updateSettings(values);
      if (result?.error) {
        toast.error(result.error);
        return;
      }
      form.reset(values);
      toast.success("Settings saved");
      router.refresh();
    });
  }

  return (
    <Form {...form}>
      <form onSubmit={form.handleSubmit(onSubmit)}>
        <Card>
          <CardHeader>
            <CardTitle>Writing style</CardTitle>
            <CardDescription>
              Tone and voice the AI uses when drafting rate-request emails to
              carriers. Shipment details are always included automatically.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <FormField
              control={form.control}
              name="writingStyle"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>Writing style guidance</FormLabel>
                  <FormControl>
                    <Textarea
                      rows={6}
                      placeholder="Warm and professional. Concise. Lead with the lane. No jargon."
                      {...field}
                    />
                  </FormControl>
                  <FormDescription>
                    Describe the tone in plain language — the AI drafts each
                    email&apos;s wording from it.
                  </FormDescription>
                  <FormMessage />
                </FormItem>
              )}
            />
            <FormField
              control={form.control}
              name="signOffName"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>Sign-off name</FormLabel>
                  <FormControl>
                    <Input placeholder="Freight Desk" {...field} />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />
          </CardContent>
          <CardFooter className="justify-end">
            <Button type="submit" disabled={isPending || !form.formState.isDirty}>
              {isPending ? "Saving…" : "Save settings"}
            </Button>
          </CardFooter>
        </Card>
      </form>
    </Form>
  );
}
