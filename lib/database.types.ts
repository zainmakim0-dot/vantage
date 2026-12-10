
export type Json = string | number | boolean | null | { [key: string]: Json | undefined } | Json[]

export type Database = {
  // Allows to automatically instantiate createClient with right options
  // instead of createClient<Database, { PostgrestVersion: 'XX' }>(URL, KEY)
  __InternalSupabase: {
    PostgrestVersion: '17.1'
  }
  "public": {
          Tables: {
            "aircraft_positions": {
                  Row: {
                    "alt_m": number | null,"callsign": string | null,"icao24": string,"lat": number,"lon": number,"squawk": string | null,"taken_at": string,"track_deg": number | null,"velocity_ms": number | null,"vertical_rate_ms": number | null
                  }
                  ComputedFields: never
                  Insert: {
                    "alt_m"?: number | null,"callsign"?: string | null,"icao24": string,"lat": number,"lon": number,"squawk"?: string | null,"taken_at": string,"track_deg"?: number | null,"velocity_ms"?: number | null,"vertical_rate_ms"?: number | null
                  }
                  Update: {
                    "alt_m"?: number | null,"callsign"?: string | null,"icao24"?: string,"lat"?: number,"lon"?: number,"squawk"?: string | null,"taken_at"?: string,"track_deg"?: number | null,"velocity_ms"?: number | null,"vertical_rate_ms"?: number | null
                  }
                  Relationships: [
                    
                  ]
                },"aircraft_snapshots": {
                  Row: {
                    "aircraft_count": number,"data": NonNullable<Json>,"id": number,"taken_at": string
                  }
                  ComputedFields: never
                  Insert: {
                    "aircraft_count": number,"data": NonNullable<Json>,"id"?: never,"taken_at": string
                  }
                  Update: {
                    "aircraft_count"?: number,"data"?: NonNullable<Json>,"id"?: never,"taken_at"?: string
                  }
                  Relationships: [
                    
                  ]
                },"events": {
                  Row: {
                    "alt_m": number | null,"dedupe_key": string,"detail": string | null,"happened_at": string,"id": number,"kind": string,"lat": number | null,"lon": number | null,"ref": string | null,"title": string
                  }
                  ComputedFields: never
                  Insert: {
                    "alt_m"?: number | null,"dedupe_key": string,"detail"?: string | null,"happened_at": string,"id"?: never,"kind": string,"lat"?: number | null,"lon"?: number | null,"ref"?: string | null,"title": string
                  }
                  Update: {
                    "alt_m"?: number | null,"dedupe_key"?: string,"detail"?: string | null,"happened_at"?: string,"id"?: never,"kind"?: string,"lat"?: number | null,"lon"?: number | null,"ref"?: string | null,"title"?: string
                  }
                  Relationships: [
                    
                  ]
                },"feed_status": {
                  Row: {
                    "item_count": number | null,"layer": string,"note": string | null,"ok": boolean,"updated_at": string | null
                  }
                  ComputedFields: never
                  Insert: {
                    "item_count"?: number | null,"layer": string,"note"?: string | null,"ok"?: boolean,"updated_at"?: string | null
                  }
                  Update: {
                    "item_count"?: number | null,"layer"?: string,"note"?: string | null,"ok"?: boolean,"updated_at"?: string | null
                  }
                  Relationships: [
                    
                  ]
                },"ingest_claims": {
                  Row: {
                    "attempted_at": string,"layer": string
                  }
                  ComputedFields: never
                  Insert: {
                    "attempted_at": string,"layer": string
                  }
                  Update: {
                    "attempted_at"?: string,"layer"?: string
                  }
                  Relationships: [
                    
                  ]
                },"items": {
                  Row: {
                    "created_at": string,"data": NonNullable<Json>,"id": string,"owner_id": string,"title": string
                  }
                  ComputedFields: never
                  Insert: {
                    "created_at"?: string,"data"?: NonNullable<Json>,"id"?: string,"owner_id"?: string,"title": string
                  }
                  Update: {
                    "created_at"?: string,"data"?: NonNullable<Json>,"id"?: string,"owner_id"?: string,"title"?: string
                  }
                  Relationships: [
                    
                  ]
                },"profiles": {
                  Row: {
                    "created_at": string,"display_name": string | null,"id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "created_at"?: string,"display_name"?: string | null,"id": string
                  }
                  Update: {
                    "created_at"?: string,"display_name"?: string | null,"id"?: string
                  }
                  Relationships: [
                    
                  ]
                },"quakes": {
                  Row: {
                    "depth_km": number | null,"id": string,"lat": number,"lon": number,"mag": number | null,"place": string | null,"time": string,"url": string | null
                  }
                  ComputedFields: never
                  Insert: {
                    "depth_km"?: number | null,"id": string,"lat": number,"lon": number,"mag"?: number | null,"place"?: string | null,"time": string,"url"?: string | null
                  }
                  Update: {
                    "depth_km"?: number | null,"id"?: string,"lat"?: number,"lon"?: number,"mag"?: number | null,"place"?: string | null,"time"?: string,"url"?: string | null
                  }
                  Relationships: [
                    
                  ]
                },"satellite_catalog": {
                  Row: {
                    "count": number,"data": NonNullable<Json>,"fetched_at": string,"id": number
                  }
                  ComputedFields: never
                  Insert: {
                    "count": number,"data": NonNullable<Json>,"fetched_at": string,"id"?: number
                  }
                  Update: {
                    "count"?: number,"data"?: NonNullable<Json>,"fetched_at"?: string,"id"?: number
                  }
                  Relationships: [
                    
                  ]
                }
          }
          Views: {
            [_ in never]: never
          }
          Functions: {
            "aircraft_trail":
{ Args: { "p_icao24": string }; Returns: {
              "alt_m": number,"lat": number,"lon": number,"taken_at": string
            }[]
                           },
"claim_ingest":
{ Args: { "p_layer": string,"p_min_gap_seconds": number }; Returns: boolean
                           },
"defer_ingest":
{ Args: { "p_layer": string,"p_seconds": number }; Returns: undefined
                           },
"ingest_aircraft":
{ Args: { "p": Json }; Returns: Json
                           },
"ingest_quakes":
{ Args: { "p": Json }; Returns: Json
                           },
"report_feed_failure":
{ Args: { "p_layer": string,"p_note": string }; Returns: undefined
                           },
"store_satellites":
{ Args: { "p": Json }; Returns: Json
                           }
          }
          Enums: {
            [_ in never]: never
          }
          CompositeTypes: {
            [_ in never]: never
          }
        }
}

type DatabaseWithoutInternals = Omit<Database, '__InternalSupabase'>

type DefaultSchema = DatabaseWithoutInternals[Extract<keyof Database, "public">]

export type Tables<
  DefaultSchemaTableNameOrOptions extends
    | keyof (DefaultSchema["Tables"] & DefaultSchema["Views"])
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
        DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])
    : never = never
> = DefaultSchemaTableNameOrOptions extends { schema: keyof DatabaseWithoutInternals }
  ? (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
      DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])[TableName] extends {
      Row: infer R
    }
    ? R
    : never
  : DefaultSchemaTableNameOrOptions extends keyof (DefaultSchema["Tables"] & DefaultSchema["Views"])
  ? (DefaultSchema["Tables"] & DefaultSchema["Views"])[DefaultSchemaTableNameOrOptions] extends {
      Row: infer R
    }
    ? R
    : never
  : never

export type TablesInsert<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never = never
> = DefaultSchemaTableNameOrOptions extends { schema: keyof DatabaseWithoutInternals }
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Insert: infer I
    }
    ? I
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
  ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
      Insert: infer I
    }
    ? I
    : never
  : never

export type TablesUpdate<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never = never
> = DefaultSchemaTableNameOrOptions extends { schema: keyof DatabaseWithoutInternals }
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Update: infer U
    }
    ? U
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
  ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
      Update: infer U
    }
    ? U
    : never
  : never

export type Enums<
  DefaultSchemaEnumNameOrOptions extends
    | keyof DefaultSchema["Enums"]
    | { schema: keyof DatabaseWithoutInternals },
  EnumName extends DefaultSchemaEnumNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"]
    : never = never
> = DefaultSchemaEnumNameOrOptions extends { schema: keyof DatabaseWithoutInternals }
  ? DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"][EnumName]
  : DefaultSchemaEnumNameOrOptions extends keyof DefaultSchema["Enums"]
  ? DefaultSchema["Enums"][DefaultSchemaEnumNameOrOptions]
  : never

export type CompositeTypes<
  PublicCompositeTypeNameOrOptions extends
    | keyof DefaultSchema["CompositeTypes"]
    | { schema: keyof DatabaseWithoutInternals },
  CompositeTypeName extends PublicCompositeTypeNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"]
    : never = never
> = PublicCompositeTypeNameOrOptions extends { schema: keyof DatabaseWithoutInternals }
  ? DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"][CompositeTypeName]
  : PublicCompositeTypeNameOrOptions extends keyof DefaultSchema["CompositeTypes"]
  ? DefaultSchema["CompositeTypes"][PublicCompositeTypeNameOrOptions]
  : never

export const Constants = {
  "public": {
          Enums: {
            
          }
        }
} as const
