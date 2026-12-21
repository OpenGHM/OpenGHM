import { redirect } from "next/navigation";

/** `/repository/model-inputs` has no page of its own (a model input is at `/repository/model-inputs/<id>`): the catalogue lists them. */
export default function ModelInputsIndexPage(): never {
  redirect("/repository");
}
